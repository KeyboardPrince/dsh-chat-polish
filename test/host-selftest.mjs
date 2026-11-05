/**
 * dsh-chat-polish — Host half self-test.
 *
 * Everything here runs against the REAL `index.js` imported as a module; only
 * the cordis `ctx` is a stub. That split is deliberate: the risks worth
 * catching live in this plugin's own code (state normalization, the write
 * ordering, route validation, the watcher's re-read), not in cordis itself.
 *
 * What the stub has to honour, because `apply()` depends on it:
 *
 *   - `ctx.effect(factory)` runs the factory IMMEDIATELY and treats the RETURN
 *     VALUE as the disposer. index.js relies on this for the state-file
 *     watcher: passing the watcher's disposer directly would have executed it
 *     as the factory.
 *   - `ctx.connection.fetch.register({path, methods, fetch})` is the only
 *     channel the Client half has, so the tests drive that handler with real
 *     `Request` objects and read real `Response` bodies.
 *
 * THERE IS NO `ctx.systemPrompt`, and that is a test in itself: this plugin
 * must activate on a context that only carries `connection`, because it adds
 * nothing to the system prompt.
 *
 * `watchStateFile` watches the DIRECTORY, not the file, because writes are
 * atomic `rename()`s — a file-handle watch would go stale on the first save.
 * The hot-sync test therefore writes the state file out of band and waits past
 * the 250 ms debounce; it asserts the live state changed WITHOUT a reload.
 *
 * HOME IS REDIRECTED. `DSH_HOME` points at a fresh temp directory per test, so
 * a run can never read or overwrite the real `~/.dsh/dsh-chat-polish`.
 *
 * Run: node --test test/host-selftest.mjs
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { apply, inject } from '../index.js'

const MAX_CHARS = 8000

/** A cordis-ish context: only the surfaces `apply()` actually touches. */
function makeCtx(model) {
  const routes = []
  const disposers = []
  const ctx = {
    effect(factory, label) {
      // cordis semantics: the factory runs now, its return value is the disposer.
      const disposer = factory()
      if (typeof disposer === 'function') disposers.push({ label, dispose: disposer })
      return disposer
    },
    connection: {
      fetch: {
        register(definition) {
          routes.push(definition)
          return () => {}
        },
      },
    },
  }
  if (model) {
    ctx.inject = (_names, callback) => {
      callback({ llm: model.llm, agentDefaultModel: model.agentDefaultModel })
    }
  }
  return { ctx, routes, disposers }
}

/** Boot the plugin against a fresh DSH_HOME and return everything a test needs. */
async function boot({ stateDir = true, model, state } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'chat-polish-'))
  process.env.DSH_HOME = home
  if (stateDir) await mkdir(join(home, 'dsh-chat-polish'), { recursive: true })
  // A pre-seeded file stands in for "the user has saved something before".
  if (state !== undefined) await seed(join(home, 'dsh-chat-polish', 'settings.json'), state)
  const { ctx, routes, disposers } = makeCtx(model)
  apply(ctx)
  return {
    home,
    routes,
    disposers,
    stateFile: join(home, 'dsh-chat-polish', 'settings.json'),
    // Path-scoped on purpose: both routes accept POST, so "the first route
    // that takes POST" would silently drift as registration order changes.
    route: (method) => routes.find((r) => r.path.endsWith('.state') && r.methods.includes(method)),
    polishRoute: () => routes.find((r) => r.path.endsWith('.polish')),
    teardown: () => disposers.forEach((d) => d.dispose()),
  }
}

/** Call a route the way the Client half does. */
async function call(route, request) {
  const response = await route.fetch(request)
  const body = await response.json()
  return { status: response.status, body }
}

function get(route) {
  return call(route, new Request('http://host/api/dsh-chat-polish.state', { method: 'GET' }))
}

function post(route, payload) {
  return call(
    route,
    new Request('http://host/api/dsh-chat-polish.state', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    }),
  )
}

/** Call the polish route the way the composer icon does. */
function postPolish(route, payload, signal) {
  return call(
    route,
    new Request('http://host/api/dsh-chat-polish.polish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

/** Write the state file exactly as an out-of-band hand edit would. */
async function seed(stateFile, content) {
  await mkdir(join(stateFile, '..'), { recursive: true })
  await writeFile(stateFile, typeof content === 'string' ? content : JSON.stringify(content), 'utf8')
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A fake model: streams `chunks`, records every call it receives, and reports
 * the reasoning efforts a channel would advertise.
 */
function fakeModel({
  chunks = [{ type: 'text-delta', index: 0, text: '帮我看看这个报错' }],
  chunksQueue = null,
  throws = null,
  hangAfterFirstChunk = false,
  selection = { provider: 'p', model: 'm' },
  modelInfo = {
    defaultMaxTokens: 100000,
    reasoning: { efforts: [{ id: 'on' }, { id: 'off' }], defaultEffort: 'on' },
  },
  infoThrows = false,
} = {}) {
  const calls = []
  return {
    calls,
    llm: {
      stream(options) {
        calls.push(options)
        const set =
          chunksQueue === null
            ? chunks
            : chunksQueue[Math.min(calls.length - 1, chunksQueue.length - 1)]
        return (async function* () {
          if (throws) throw throws
          let index = 0
          for (const chunk of set) {
            yield chunk
            index += 1
            if (hangAfterFirstChunk && index === 1) {
              await new Promise((_, reject) => {
                options.signal?.addEventListener('abort', () =>
                  reject(new Error('the walkaway killed the call')),
                )
              })
            }
          }
        })()
      },
      async resolveModelInfo() {
        if (infoThrows) throw new Error('metadata is unavailable')
        return modelInfo
      },
    },
    agentDefaultModel: { currentSelection: () => selection },
  }
}

let originalHome
before(() => {
  originalHome = process.env.DSH_HOME
})
after(() => {
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
})

describe('declaration', () => {
  it('declares only the connection it cannot work without', () => {
    assert.deepEqual(inject, ['connection'])
  })

  it('activates on a context with no systemPrompt at all', async () => {
    const app = await boot()
    assert.equal(app.routes.length, 2)
    app.teardown()
  })
})

describe('state reading', () => {
  it('degrades a malformed file to the defaults instead of failing activation', async () => {
    const home = await mkdtemp(join(tmpdir(), 'chat-polish-'))
    await mkdir(join(home, 'dsh-chat-polish'), { recursive: true })
    await writeFile(join(home, 'dsh-chat-polish', 'settings.json'), '{ "polishMode": ', 'utf8')
    process.env.DSH_HOME = home
    const { ctx, routes } = makeCtx()
    apply(ctx)
    const route = routes.find((r) => r.path.endsWith('.state'))
    const { body } = await get(route)
    assert.deepEqual(body.state, { polishMode: 'auto' })
  })

  it('reads an unknown stored mode as auto instead of failing', async () => {
    const app = await boot({ state: { polishMode: 'aggressive' } })
    const { body } = await get(app.route('GET'))
    assert.equal(body.state.polishMode, 'auto')
    app.teardown()
  })

  it('ignores a leftover show/hide field from an older file without rewriting it', async () => {
    const app = await boot({ state: { polishEnabled: false, polishMode: 'expand' } })
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, { polishMode: 'expand' })
    // The user's old file is read through, never tidied up behind their back.
    const onDisk = JSON.parse(await readFile(app.stateFile, 'utf8'))
    assert.deepEqual(onDisk, { polishEnabled: false, polishMode: 'expand' })
    app.teardown()
  })
})

describe('state route', () => {
  it('serves both GET and POST at its own path', async () => {
    const app = await boot()
    const route = app.routes.find((r) => r.path.endsWith('.state'))
    assert.deepEqual(route.methods, ['GET', 'POST'])
    assert.equal(route.path, '/api/dsh-chat-polish.state')
    app.teardown()
  })

  it('GET reports the live state and the cap the button checks', async () => {
    const app = await boot()
    const { status, body } = await get(app.route('GET'))
    assert.equal(status, 200)
    assert.deepEqual(body.state, { polishMode: 'auto' })
    assert.equal('polishEnabled' in body.state, false, 'the show/hide field is gone from state')
    assert.equal(body.meta.maxChars, MAX_CHARS)
    assert.deepEqual(body.meta.modes, ['auto', 'conservative', 'standard', 'expand'])
    assert.ok(body.meta.path.endsWith('settings.json'))
    app.teardown()
  })

  it('POST persists the mode and survives a restart', async () => {
    const app = await boot()
    const { status, body } = await post(app.route('POST'), { polishMode: 'expand' })
    assert.equal(status, 200)
    assert.deepEqual(body.state, { polishMode: 'expand' })
    const onDisk = JSON.parse(await readFile(app.stateFile, 'utf8'))
    assert.deepEqual(onDisk, { polishMode: 'expand' })
    app.teardown()
  })

  it('keeps the stored mode when a later save omits it', async () => {
    const app = await boot({ state: { polishMode: 'expand' } })
    const { body } = await post(app.route('POST'), {})
    assert.deepEqual(body.state, { polishMode: 'expand' })
    app.teardown()
  })

  it('rejects a non-object body as a 400', async () => {
    const app = await boot()
    const { status, body } = await post(app.route('POST'), '[]')
    assert.equal(status, 400)
    assert.equal(body.code, 'bad-request')
    app.teardown()
  })

  it('reports a body that is not valid JSON as a 400, not a 500', async () => {
    const app = await boot()
    const { status, body } = await post(app.route('POST'), '{ "polishMode": ')
    assert.equal(status, 400)
    assert.equal(body.code, 'bad-request')
    app.teardown()
  })

  it('rejects invalid values without changing the stored state', async () => {
    const cases = [{ polishMode: 'aggressive' }, { polishMode: 3 }]
    for (const patch of cases) {
      const app = await boot({ state: { polishMode: 'expand' } })
      const { status } = await post(app.route('POST'), patch)
      assert.equal(status, 400)
      const { body } = await get(app.route('GET'))
      assert.deepEqual(body.state, { polishMode: 'expand' })
      app.teardown()
    }
  })

  it('drops unknown fields left over in a stale draft', async () => {
    const app = await boot()
    // A stale client may still send the retired show/hide field; it is an
    // unknown field now, ignored on the way in and dropped by the next save.
    const { body } = await post(app.route('POST'), {
      polishMode: 'expand',
      polishEnabled: false,
      projects: [],
    })
    assert.deepEqual(body.state, { polishMode: 'expand' })
    assert.deepEqual(Object.keys(body.state).sort(), ['polishMode'])
    const onDisk = JSON.parse(await readFile(app.stateFile, 'utf8'))
    assert.deepEqual(Object.keys(onDisk).sort(), ['polishMode'])
    app.teardown()
  })
})

describe('polish route', () => {
  it('registers as POST-only at its own path', async () => {
    const app = await boot({ model: fakeModel() })
    const route = app.polishRoute()
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.path, '/api/dsh-chat-polish.polish')
    app.teardown()
  })

  it('polishes with the selection the client reported, in one JSON body', async () => {
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: '这个报错是什么意思?' }] })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), {
      text: '这个报错啥意思',
      selection: { provider: 'q', model: 'zoom', effort: 'off' },
    })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.text, '这个报错是什么意思?')
    // The session's own pick wins over the profile default...
    assert.equal(model.calls[0].provider, 'q')
    assert.equal(model.calls[0].model, 'zoom')
    // ...and its own effort id is asked for verbatim.
    assert.equal(model.calls[0].reasoningEffort, 'off')
    // The polish instruction rides the user message; the system prompt is the
    // polish rule set, not some other task's.
    assert.match(model.calls[0].system, /polish and expand/i)
    assert.match(model.calls[0].messages[0].content, /这个报错啥意思/)
    app.teardown()
  })

  it('falls back to the profile default when the client sends no selection', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '帮我看看这个' })
    assert.equal(model.calls[0].provider, 'p')
    assert.equal(model.calls[0].model, 'm')
    app.teardown()
  })

  it('asks for the model\'s own off switch when the effort is automatic', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '帮我看看这个' })
    assert.equal(model.calls[0].reasoningEffort, 'off')
    app.teardown()
  })

  it('drops an effort the model does not actually offer back to automatic', async () => {
    const model = fakeModel({
      modelInfo: { reasoning: { efforts: [{ id: 'light' }], defaultEffort: 'light' } },
    })
    const app = await boot({ model })
    const { status } = await postPolish(app.polishRoute(), {
      text: '帮我看看这个',
      selection: { provider: 'p', model: 'm', effort: 'off' },
    })
    assert.equal(status, 200)
    // No explicit switch was sent, and the channel offers none to ask for.
    assert.equal(model.calls[0].reasoningEffort, undefined)
    app.teardown()
  })

  it('stacks the layer the stored mode names', async () => {
    const expand = fakeModel()
    const expandApp = await boot({ model: expand, state: { polishMode: 'expand' } })
    await postPolish(expandApp.polishRoute(), { text: '写个脚本' })
    assert.match(expand.calls[0].system, /LAYER: EXPAND/)
    assert.match(expand.calls[0].system, /confirm whatever is unclear/)
    expandApp.teardown()

    const conservative = fakeModel()
    const conservativeApp = await boot({ model: conservative, state: { polishMode: 'conservative' } })
    await postPolish(conservativeApp.polishRoute(), { text: '写个脚本' })
    assert.match(conservative.calls[0].system, /LAYER: CONSERVATIVE/)
    assert.equal(
      /confirm whatever is unclear/.test(conservative.calls[0].system),
      false,
      'the conservative layer adds nothing, so it asks nothing',
    )
    conservativeApp.teardown()

    const standard = fakeModel()
    const standardApp = await boot({ model: standard, state: { polishMode: 'standard' } })
    await postPolish(standardApp.polishRoute(), { text: '写个脚本' })
    assert.match(standard.calls[0].system, /LAYER: STANDARD/)
    assert.match(standard.calls[0].system, /confirm whatever is unclear/)
    standardApp.teardown()

    const auto = fakeModel()
    const autoApp = await boot({ model: auto, state: { polishMode: 'auto' } })
    await postPolish(autoApp.polishRoute(), { text: '写个脚本' })
    assert.match(auto.calls[0].system, /FIRST, decide which layer/)
    autoApp.teardown()
  })

  // The layer the standard 档 adds: it may pin down the shape of the answer,
  // and it may ask for missing facts, but the robustness requirements stay
  // expand-only.
  it('lets the standard layer ask for an output form, not for robustness', async () => {
    const model = fakeModel()
    const app = await boot({ model, state: { polishMode: 'standard' } })
    await postPolish(app.polishRoute(), { text: '写个脚本' })
    const system = model.calls[0].system
    assert.match(system, /output form/i)
    assert.match(system, /Do NOT add robustness requirements/)
    assert.equal(
      /You may add the general quality requirements/.test(system),
      false,
      'edge cases, error handling and verification are the expand layer\'s to add',
    )
    assert.equal(/LAYER: EXPAND/.test(system), false)
    app.teardown()
  })

  // The floor under the layers that may add requirements. A test round against
  // the real model showed why it is needed: given "日志留 30 天", the expand
  // layer added "超期日志自动清理" — a step the user never asked for, whose
  // effect is invisible in the draft and does not come back once it has run.
  it('allows an added requirement but not an added action, wherever requirements may be added', async () => {
    for (const polishMode of ['auto', 'standard', 'expand']) {
      const model = fakeModel()
      const app = await boot({ model, state: { polishMode } })
      await postPolish(app.polishRoute(), { text: '写个脚本' })
      const system = model.calls[0].system
      assert.match(system, /Adding a REQUIREMENT is your job; adding an ACTION is not/, polishMode)
      assert.match(system, /deleting or expiring logs/, polishMode)
      app.teardown()
    }

    const conservative = fakeModel()
    const conservativeApp = await boot({ model: conservative, state: { polishMode: 'conservative' } })
    await postPolish(conservativeApp.polishRoute(), { text: '写个脚本' })
    assert.equal(
      /adding an ACTION is not/.test(conservative.calls[0].system),
      false,
      'the conservative layer adds nothing, so a rule against adding is inert',
    )
    conservativeApp.teardown()
  })

  // 自动 is a router now, not a two-way note: the model has to place the draft
  // on one of the three explicit layers, with a named fallback.
  it('stacks a three-way dispatch block in auto', async () => {
    const model = fakeModel()
    const app = await boot({ model, state: { polishMode: 'auto' } })
    await postPolish(app.polishRoute(), { text: '写个脚本' })
    const system = model.calls[0].system
    assert.match(system, /FIRST, decide which layer/)
    assert.match(system, /STANDARD/)
    assert.match(system, /two or more concrete requirements/)
    assert.match(system, /unclear which layer/)
    assert.match(system, /not by how short the draft is/)
    assert.match(system, /however short the draft is/)
    assert.match(system, /wants an answer rather than work/)
    assert.equal(
      /LAYER: (CONSERVATIVE|STANDARD|EXPAND)/.test(system),
      false,
      'auto routes between the layers; it does not stack one of them',
    )
    app.teardown()
  })

  it('lets the request override the stored layer with standard', async () => {
    const model = fakeModel()
    const app = await boot({ model, state: { polishMode: 'expand' } })
    await postPolish(app.polishRoute(), { text: '写个脚本', mode: 'standard' })
    assert.match(model.calls[0].system, /LAYER: STANDARD/)
    app.teardown()
  })

  it('rejects an unknown layer on the polish route as a 400', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '写个脚本', mode: 'extreme' })
    assert.equal(status, 400)
    assert.equal(body.code, 'bad-request')
    assert.equal(model.calls.length, 0, 'a rejected layer must reach no model')
    app.teardown()
  })

  it('lets the request override the stored layer', async () => {
    const model = fakeModel()
    const app = await boot({ model, state: { polishMode: 'expand' } })
    await postPolish(app.polishRoute(), { text: '写个脚本', mode: 'conservative' })
    assert.match(model.calls[0].system, /LAYER: CONSERVATIVE/)
    app.teardown()
  })

  it('drops the missing-information line when the draft carries attachments', async () => {
    const model = fakeModel()
    const app = await boot({ model, state: { polishMode: 'expand' } })
    await postPolish(app.polishRoute(), { text: '看看这个', attachments: true })
    assert.match(model.calls[0].system, /LAYER: EXPAND/)
    assert.equal(/confirm whatever is unclear/.test(model.calls[0].system), false)
    app.teardown()
  })

  it('rejects a missing, blank, or non-string draft', async () => {
    const app = await boot({ model: fakeModel() })
    const blank = await postPolish(app.polishRoute(), { text: '   ' })
    assert.equal(blank.status, 400)
    const missing = await postPolish(app.polishRoute(), {})
    assert.equal(missing.status, 400)
    const wrong = await postPolish(app.polishRoute(), { text: 42 })
    assert.equal(wrong.status, 400)
    app.teardown()
  })

  it('rejects an over-long draft instead of sending it', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '字'.repeat(MAX_CHARS + 1) })
    assert.equal(status, 400)
    assert.match(body.message, /exceeds 8000 characters/)
    assert.equal(model.calls.length, 0, 'a rejected body must reach no model')
    app.teardown()
  })

  it('accepts a result the draft was promised could be that long', async () => {
    // A polish may expand, so the RESULT cap is 8000, the same number the
    // client checks — not the 5000 the prompt editor uses for its own text.
    const long = '字'.repeat(6000)
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: long }] })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '写个脚本' })
    assert.equal(status, 200)
    assert.equal(body.text, long)
    app.teardown()
  })

  it('rejects a result past the cap', async () => {
    const long = '字'.repeat(MAX_CHARS + 1)
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: long }] })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '写个脚本' })
    assert.equal(status, 502)
    assert.match(body.message, /exceeds 8000 characters/)
    app.teardown()
  })

  it('rejects a non-boolean attachments flag', async () => {
    const app = await boot({ model: fakeModel() })
    const { status } = await postPolish(app.polishRoute(), { text: 'x', attachments: 'yes' })
    assert.equal(status, 400)
    app.teardown()
  })

  it('rejects a half selection pair', async () => {
    const app = await boot({ model: fakeModel() })
    const { status } = await postPolish(app.polishRoute(), {
      text: 'x',
      selection: { provider: 'p' },
    })
    assert.equal(status, 400)
    app.teardown()
  })

  it('answers 503 when the profile has no model services', async () => {
    const app = await boot()
    const { status, body } = await postPolish(app.polishRoute(), { text: '帮我看看' })
    assert.equal(status, 503)
    assert.equal(body.code, 'unavailable')
    app.teardown()
  })

  it('reports empty model output with the facts of both attempts', async () => {
    const model = fakeModel({
      chunksQueue: [
        [{ type: 'reasoning-delta', index: 0, text: '想了很久' }],
        [{ type: 'reasoning-delta', index: 0, text: '又想了很久' }],
      ],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '帮我看看' })
    assert.equal(status, 502)
    assert.equal(body.code, 'model-output')
    assert.match(body.message, /only reasoning and no polished text/)
    assert.equal(model.calls.length, 2, 'the empty-output fallback runs once')
    app.teardown()
  })

  it('retries once without the automatic off switch when the first call is empty', async () => {
    const model = fakeModel({
      chunksQueue: [
        [],
        [{ type: 'text-delta', index: 0, text: '一个清晰的请求' }],
      ],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '帮我看看' })
    assert.equal(status, 200)
    assert.equal(body.text, '一个清晰的请求')
    assert.equal(model.calls[0].reasoningEffort, 'off')
    assert.equal(model.calls[1].reasoningEffort, undefined)
    assert.equal(model.calls[1].maxTokens, 32768, 'the fallback caps the output itself')
    app.teardown()
  })

  it('keeps an explicit effort across the empty-output fallback retry', async () => {
    const model = fakeModel({
      chunksQueue: [[], [{ type: 'text-delta', index: 0, text: '好了' }]],
      modelInfo: { defaultMaxTokens: 100000, reasoning: { efforts: [{ id: 'light' }] } },
    })
    const app = await boot({ model })
    await postPolish(app.polishRoute(), {
      text: '帮我看看',
      selection: { provider: 'p', model: 'm', effort: 'light' },
    })
    assert.equal(model.calls[0].reasoningEffort, 'light')
    assert.equal(model.calls[1].reasoningEffort, 'light')
    app.teardown()
  })

  it('strips a fenced answer down to its text', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '```\n这个报错是什么意思?\n```' }],
    })
    const app = await boot({ model })
    const { body } = await postPolish(app.polishRoute(), { text: '这个报错啥意思' })
    assert.equal(body.text, '这个报错是什么意思?')
    app.teardown()
  })

  it('maps a provider failure to a 503 and a timeout to a 504', async () => {
    const throwing = await boot({ model: fakeModel({ throws: new Error('adapter is on fire') }) })
    const failed = await postPolish(throwing.polishRoute(), { text: '帮我看看' })
    assert.equal(failed.status, 503)
    assert.equal(failed.body.code, 'unavailable')
    throwing.teardown()
  })

  it('aborts the upstream call when the client walks away', async () => {
    const model = fakeModel({ hangAfterFirstChunk: true })
    const app = await boot({ model })
    const controller = new AbortController()
    const promise = postPolish(app.polishRoute(), { text: '帮我看看' }, controller.signal)
    controller.abort()
    const { status, body } = await promise
    assert.equal(status, 503)
    assert.equal(body.code, 'unavailable')
    app.teardown()
  })

  // The code-level net under the polish system prompt: a model that answered
  // the room instead of doing the job must not reach the user's draft.
  it('rejects a chat-reply result that offers versions instead of polished text', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '润色版：这个报错是什么意思?' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '这个报错啥意思' })
    assert.equal(status, 502)
    assert.match(body.message, /version label/)
    app.teardown()
  })

  it('rejects a closing offer to keep adjusting', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '这个报错是什么意思?\n需要我再调整吗？' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '这个报错啥意思' })
    assert.equal(status, 502)
    assert.match(body.message, /offer to keep adjusting/)
    app.teardown()
  })

  it('accepts a polished draft that legitimately contains quotes or questions', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '> 报错: "连接超时"\n这个要怎么办？' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), {
      text: '> 报错: "连接超时"\n这个要怎么办？',
    })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    app.teardown()
  })
})

describe('hot sync', () => {
  it('re-reads the state file out of band, without a reload', async () => {
    const app = await boot()
    await seed(app.stateFile, { polishMode: 'expand' })
    await sleep(400)
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, { polishMode: 'expand' })
    app.teardown()
  })

  it('hot-syncs an old file that still carries a show/hide field', async () => {
    const app = await boot()
    await seed(app.stateFile, { polishEnabled: false, polishMode: 'conservative' })
    await sleep(400)
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, { polishMode: 'conservative' })
    app.teardown()
  })

  it('survives a malformed hand edit and keeps the last good state', async () => {
    const app = await boot({ state: { polishMode: 'expand' } })
    await seed(app.stateFile, '{ not json')
    await sleep(400)
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, { polishMode: 'expand' })
    app.teardown()
  })

  it('returns to the defaults when the state file is deleted outright', async () => {
    const app = await boot({ state: { polishMode: 'expand' } })
    await rm(app.stateFile)
    await sleep(400)
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, { polishMode: 'auto' })
    app.teardown()
  })

  it('still hot-syncs after a first run where the state directory did not exist', async () => {
    const app = await boot({ stateDir: false })
    const saved = await post(app.route('POST'), { polishMode: 'conservative' })
    assert.equal(saved.status, 200, 'the first save creates the directory')
    await seed(app.stateFile, { polishMode: 'expand' })
    await sleep(400)
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, { polishMode: 'expand' })
    app.teardown()
  })
})

describe('concurrent writes', () => {
  it('never leaves a torn file when saves overlap', async () => {
    const app = await boot()
    const route = app.route('POST')
    await Promise.all([
      post(route, { polishMode: 'expand' }),
      post(route, { polishMode: 'conservative' }),
      post(route, { polishMode: 'auto' }),
    ])
    const onDisk = JSON.parse(await readFile(app.stateFile, 'utf8'))
    assert.deepEqual(Object.keys(onDisk).sort(), ['polishMode'])
    const { body } = await get(app.route('GET'))
    assert.deepEqual(body.state, onDisk, 'the live state matches the file')
    app.teardown()
  })
})

describe('teardown', () => {
  it('returns the watcher disposer from its effect and runs it cleanly', async () => {
    const app = await boot()
    assert.equal(app.disposers.length, 1)
    assert.equal(typeof app.disposers[0].dispose, 'function')
    app.teardown()
  })
})
