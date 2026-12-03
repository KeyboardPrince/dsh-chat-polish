/**
 * dsh-chat-polish — Host half self-test.
 *
 * Everything here runs against the REAL `index.js` imported as a module; only
 * the cordis `ctx` is a stub. That split is deliberate: the risks worth
 * catching live in this plugin's own code (route validation, prompt assembly,
 * the model-call fallbacks), not in cordis itself.
 *
 * What the stub has to honour, because `apply()` depends on it:
 *
 *   - `ctx.connection.fetch.register({path, methods, fetch})` is the only
 *     channel the Client half has, so the tests drive that handler with real
 *     `Request` objects and read real `Response` bodies.
 *
 * THERE IS NO `ctx.systemPrompt`, and that is a test in itself: this plugin
 * must activate on a context that only carries `connection`, because it adds
 * nothing to the system prompt.
 *
 * THERE IS NO STATE. The plugin writes no file and watches none, so a run can
 * not touch the real `~/.dsh`, and every test boots the same way.
 *
 * Run: node --test test/host-selftest.mjs
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { apply, Config, inject, polishBlocks } from '../index.js'

const MAX_CHARS = 8000
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** A stable config reference shaped like the cosmokit volatile protocol. */
function makeVolatile(initial = null) {
  let current = initial
  return Object.freeze({
    get: () => current,
    [VOLATILE_WRITE]: (value) => {
      current = value
    },
  })
}

/** A cordis-ish context: only the surfaces `apply()` actually touches. */
function makeCtx(model, { editor = null, settings = null } = {}) {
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
  if (editor) {
    ctx.fiber = { entry: editor.entry }
    ctx.get = (name) => (name === 'configEditor' ? editor.editor : undefined)
  }
  if (model || settings) {
    ctx.inject = (_names, callback) => {
      const child = {
        effect(factory, label) {
          const disposer = factory()
          if (typeof disposer === 'function') disposers.push({ label, dispose: disposer })
          return disposer
        },
      }
      callback({
        llm: model?.llm,
        agentDefaultModel: model?.agentDefaultModel,
        settings,
      })
    }
  }
  return { ctx, routes, disposers }
}

/** Boot the plugin against a stub context and return everything a test needs. */
async function boot({ model, config = null, editor = null, settings = null, timeoutMs } = {}) {
  const { ctx, routes, disposers } = makeCtx(model, { editor, settings })
  // An editor stub carries the config whose volatile ref it commits into; a
  // bare `config` works when a test needs a pre-set value without an editor.
  apply(ctx, config ?? editor?.config ?? null, timeoutMs !== undefined ? { timeoutMs } : undefined)
  return {
    routes,
    disposers,
    route: (suffix) => routes.find((r) => r.path.endsWith(suffix)),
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

/** POST a JSON body to one of the picker routes. */
function postRoute(route, path, payload) {
  return call(
    route,
    new Request(`http://host${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
}

/** A config editor stub: validates through Config and commits into the live ref, matching Cordis. */
function makeEditor() {
  const entry = { id: 'dsh-chat-polish' }
  const edits = []
  let raw = {}
  const initial = Config['~standard'].validate(raw)
  assert.equal(initial.issues, undefined)
  const ref = initial.value.polishModel
  const editor = {
    async edit(_entry, change) {
      raw = change({ ...raw })
      const candidate = Config['~standard'].validate(raw)
      if (candidate.issues) throw new Error(candidate.issues.map((i) => i.message).join('; '))
      ref[VOLATILE_WRITE](candidate.value.polishModel.get())
      edits.push({ ...raw })
    },
  }
  return { entry, edits, editor, ref, config: { polishModel: ref } }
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
  catalogThrowsProvider = null,
} = {}) {
  const calls = []
  const stats = { resolveInfoCalls: 0 }
  const providers = [
    { id: 'p', name: 'Provider P' },
    { id: 'q', name: 'Provider Q' },
  ]
  const models = {
    p: [
      { provider: 'p', id: 'm', name: 'Model M' },
      { provider: 'p', id: 'm2', name: 'Model M2' },
    ],
    q: [{ provider: 'q', id: 'zoom', name: 'Model Zoom' }],
  }
  return {
    calls,
    stats,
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
        stats.resolveInfoCalls += 1
        if (infoThrows) throw new Error('metadata is unavailable')
        return modelInfo
      },
      listProviders() {
        return providers.map((entry) => ({ ...entry }))
      },
      async listModels(provider) {
        if (provider === catalogThrowsProvider) throw new Error('the catalog is broken')
        return (models[provider] ?? []).map((entry) => ({ ...entry }))
      },
    },
    agentDefaultModel: { currentSelection: () => selection },
  }
}

describe('declaration', () => {
  it('declares only the connection it cannot work without', () => {
    assert.deepEqual(inject, ['connection'])
  })

  it('activates on a context with no systemPrompt at all', async () => {
    const app = await boot()
    // Polish, catalog and config: the picker's two routes carry no system
    // prompt either. Nothing here reaches prompt assembly.
    assert.equal(app.routes.length, 3)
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
    const user = model.calls[0].messages[0].content.map((block) => block.text).join('')
    assert.match(user, /这个报错啥意思/)
    // The draft is the first thing the model reads and the output directive is
    // the last: a replacement call is decided by the end of its context.
    assert.ok(
      user.indexOf('这个报错啥意思') < user.indexOf('Polish this draft'),
      'the draft comes before the instruction',
    )
    assert.match(user, /Output the finished draft and nothing else\.$/)
    app.teardown()
  })

  it('sends the user message content as text blocks, not a bare string', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '帮我看看这个' })
    const content = model.calls[0].messages[0].content
    assert.ok(Array.isArray(content), 'pi-ai adapters call content.some and need an array of blocks')
    assert.ok(
      content.every((block) => block && block.type === 'text' && typeof block.text === 'string'),
      'every block must be a text block',
    )
    assert.match(content.map((block) => block.text).join(''), /帮我看看这个/)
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

  // The composition is pinned STRUCTURALLY — which blocks, in what order — so
  // rewriting a rule cannot break it and a block that goes missing cannot pass
  // it.
  it('stacks the blocks the prompt is made of, in order', () => {
    assert.deepEqual(
      polishBlocks(false).map((block) => block.id),
      ['core', 'paste', 'router', 'missing', 'no-actions', 'deai', 'self-check', 'contract'],
    )
    assert.deepEqual(
      polishBlocks(true).map((block) => block.id),
      ['core', 'paste', 'router', 'no-actions', 'deai', 'self-check', 'contract'],
      'an attachment may already answer the clarifying line, so that block is dropped',
    )
  })

  it('sends exactly those blocks, in that order', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '写个脚本' })
    assert.equal(
      model.calls[0].system,
      polishBlocks(false).map((block) => block.text).join('\n\n'),
      'the system prompt is the stacked blocks and nothing else',
    )
    app.teardown()
  })

  // What each block has to SAY, one group per block, so a reworded rule fails
  // in the test that names it rather than somewhere it merely happens to sit.
  it('keeps each block saying the thing the prompt depends on', () => {
    const byId = Object.fromEntries(polishBlocks(false).map((block) => [block.id, block.text]))
    assert.match(byId.router, /FIRST, decide which layer/)
    assert.match(byId.router, /two or more concrete requirements/)
    assert.match(byId.router, /unclear which layer/)
    assert.match(byId.router, /not by how short the draft is/)
    assert.match(byId.router, /however short the draft is/)
    assert.match(byId.router, /wants an answer rather than work/)
    assert.match(byId.router, /IN YOUR HEAD ONLY and never in your reply/)
    assert.match(byId.router, /fits two layers, take the HIGHER one/)
    assert.match(byId.router, /no layer name, no heading, no note about your choice/)
    assert.match(byId['no-actions'], /Adding a REQUIREMENT is your job; adding an ACTION is not/)
    assert.match(byId['no-actions'], /deleting or expiring logs/)
    assert.match(byId.missing, /confirm whatever is unclear/)
    assert.match(byId['self-check'], /compare the draft and your reply statement by statement/)
    assert.match(byId['self-check'], /Fix only the parts that fail one of these three/)
    assert.match(byId.contract, /YOUR REPLY IS THE NEW DRAFT/)
  })

  it('leaves the clarifying block out when the draft carries attachments', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '看看这个', attachments: true })
    const missing = polishBlocks(false).find((block) => block.id === 'missing').text
    assert.ok(
      !model.calls[0].system.includes(missing),
      'an attachment may already answer the question this block would ask',
    )
    assert.match(model.calls[0].system, /FIRST, decide which layer/)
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

    const hanging = await boot({ model: fakeModel({ hangAfterFirstChunk: true }), timeoutMs: 30 })
    const timedOut = await postPolish(hanging.polishRoute(), { text: '帮我看看' })
    assert.equal(timedOut.status, 504)
    assert.equal(timedOut.body.code, 'timeout')
    hanging.teardown()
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
    assert.equal(model.calls.length, 0, 'pre-aborted signal must not start llm.stream')
    app.teardown()
  })

  it('resolves model capabilities only once per polish', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), {
      text: '帮我看看',
      selection: { provider: 'p', model: 'm', effort: 'on' },
    })
    assert.equal(model.stats.resolveInfoCalls, 1)
    app.teardown()
  })

  it('shares the timeout budget across the empty-output fallback retry', async () => {
    const model = fakeModel({
      chunksQueue: [
        [{ type: 'text-delta', index: 0, text: '' }],
        [{ type: 'text-delta', index: 0, text: '' }],
      ],
      hangAfterFirstChunk: true,
    })
    const app = await boot({ model, timeoutMs: 40 })
    const started = Date.now()
    const { status, body } = await postPolish(app.polishRoute(), { text: '帮我看看' })
    const elapsed = Date.now() - started
    assert.equal(status, 504)
    assert.equal(body.code, 'timeout')
    assert.ok(elapsed < 500, `expected shared timeout budget, took ${elapsed}ms`)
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

  it('keeps a version label the draft itself opened with', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: 'v2: change the timeout from 30s to 60s' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: 'v2: change the timeout' })
    assert.equal(status, 200)
    assert.match(body.text, /^v2:/)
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

  it('rejects an English closing offer unless the original draft ended with one', async () => {
    const chatty = fakeModel({
      chunks: [
        {
          type: 'text-delta',
          index: 0,
          text: 'Please explain this error.\nLet me know if you want me to adjust anything!',
        },
      ],
    })
    const app1 = await boot({ model: chatty })
    const rejected = await postPolish(app1.polishRoute(), { text: 'explain this error' })
    assert.equal(rejected.status, 502)
    assert.match(rejected.body.message, /offer to keep adjusting/)
    app1.teardown()

    const faithful = fakeModel({
      chunks: [
        {
          type: 'text-delta',
          index: 0,
          text: 'Could you review this PR?\nLet me know if you need anything else.',
        },
      ],
    })
    const app2 = await boot({ model: faithful })
    const accepted = await postPolish(app2.polishRoute(), {
      text: 'review this PR\nLet me know if you need anything else.',
    })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.ok, true)
    app2.teardown()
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

describe('polish model picker', () => {
  it('serves the full catalog and skips a provider whose enumeration fails', async () => {
    const model = fakeModel({ catalogThrowsProvider: 'q' })
    const app = await boot({ model })
    const { status, body } = await postRoute(
      app.route('.catalog'),
      '/api/dsh-chat-polish.catalog',
      {},
    )
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.deepEqual(body.groups, [
      {
        id: 'p',
        name: 'Provider P',
        models: [
          { id: 'm', name: 'Model M' },
          { id: 'm2', name: 'Model M2' },
        ],
      },
    ])
    assert.equal(body.saved, null)
    app.teardown()
  })

  it('saves a listed model and reads it back; blank or unknown values are rejected', async () => {
    const model = fakeModel()
    const store = makeEditor()
    const app = await boot({ model, editor: store })
    const configRoute = app.route('.config')

    const blank = await postRoute(configRoute, '/api/dsh-chat-polish.config', {
      polishModel: { provider: '  ', model: 'm' },
    })
    assert.equal(blank.status, 400)
    const unknown = await postRoute(configRoute, '/api/dsh-chat-polish.config', {
      polishModel: { provider: 'q', model: 'gone' },
    })
    assert.equal(unknown.status, 400)
    assert.equal(model.calls.length, 0, 'a rejected save reaches no model')
    assert.deepEqual(store.edits, [], 'a rejected save writes nothing')

    const save = await postRoute(configRoute, '/api/dsh-chat-polish.config', {
      polishModel: { provider: 'q', model: 'zoom' },
    })
    assert.equal(save.status, 200)
    assert.deepEqual(save.body, { ok: true, saved: { provider: 'q', model: 'zoom' } })

    // Write-then-read: the catalog reports the same persisted value.
    const catalog = await postRoute(app.route('.catalog'), '/api/dsh-chat-polish.catalog', {})
    assert.deepEqual(catalog.body.saved, { provider: 'q', model: 'zoom' })

    const reset = await postRoute(configRoute, '/api/dsh-chat-polish.config', { polishModel: null })
    assert.equal(reset.status, 200)
    assert.deepEqual(reset.body, { ok: true, saved: null })
    app.teardown()
  })

  it('polishes with the pinned model at 自动, ignoring the session selection', async () => {
    const model = fakeModel()
    const store = makeEditor()
    store.ref[VOLATILE_WRITE]({ provider: 'q', model: 'zoom' })
    const app = await boot({ model, config: store.config })
    const { status, body } = await postPolish(app.polishRoute(), {
      text: '帮我看看这个',
      selection: { provider: 'p', model: 'm', effort: 'on' },
    })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(model.calls.length, 1)
    assert.equal(model.calls[0].provider, 'q')
    assert.equal(model.calls[0].model, 'zoom')
    // No effort id at all: the channel's own default, not the session's `on`
    // and not the automatic off-switch hint either.
    assert.ok(
      model.calls[0].reasoningEffort === undefined || model.calls[0].reasoningEffort === null,
      'a pinned polish model runs at 自动',
    )
    app.teardown()
  })

  it('answers model-unavailable for a pinned model no longer listed, without calling llm', async () => {
    const model = fakeModel()
    const store = makeEditor()
    store.ref[VOLATILE_WRITE]({ provider: 'gone', model: 'nope' })
    const app = await boot({ model, config: store.config })
    const { status, body } = await postPolish(app.polishRoute(), { text: '帮我看看这个' })
    assert.equal(status, 503)
    assert.equal(body.code, 'model-unavailable')
    assert.equal(model.calls.length, 0, 'an unavailable pinned model must reach no model')
    app.teardown()
  })

  it('keeps the unpinned polish path exactly as it was', async () => {
    const model = fakeModel({
      // The session's explicit effort survives even when the model does not
      // offer it: the drop-to-自动 logic runs in polishDraft itself.
      modelInfo: { reasoning: { efforts: [{ id: 'light' }], defaultEffort: 'light' } },
    })
    const app = await boot({ model })
    const { status } = await postPolish(app.polishRoute(), {
      text: '帮我看看这个',
      selection: { provider: 'p', model: 'm', effort: 'off' },
    })
    assert.equal(status, 200)
    // The session's pick wins; the unsupported effort is dropped, and no
    // reasoningEffort is sent at all.
    assert.equal(model.calls[0].provider, 'p')
    assert.equal(model.calls[0].model, 'm')
    assert.equal(model.calls[0].reasoningEffort, undefined)

    // No selection: the profile default, and the automatic off hint.
    const fallbackModel = fakeModel()
    const fallback = await boot({ model: fallbackModel })
    await postPolish(fallback.polishRoute(), { text: '帮我看看这个' })
    assert.equal(fallbackModel.calls[0].provider, 'p')
    assert.equal(fallbackModel.calls[0].model, 'm')
    assert.equal(fallbackModel.calls[0].reasoningEffort, 'off')
    fallback.teardown()
    app.teardown()
  })

  it('declares polishModel volatile in the Config schema', () => {
    assert.equal(Config['~standard'].vendor, 'schemastery')
    const field = Config.dict.polishModel
    assert.equal(field.meta.volatile, true)
    assert.equal(field.meta.default, null)
    const first = Config['~standard'].validate({})
    assert.equal(first.issues, undefined)
    assert.equal(typeof first.value.polishModel.get, 'function')
    assert.equal(first.value.polishModel.get(), null)

    const second = Config['~standard'].validate({
      polishModel: { provider: ' q ', model: ' zoom ' },
    })
    assert.equal(second.issues, undefined)
    assert.deepEqual(second.value.polishModel.get(), { provider: 'q', model: 'zoom' })
    assert.ok(Object.isFrozen(second.value.polishModel.get()))
    assert.notEqual(first.value.polishModel, second.value.polishModel)

    first.value.polishModel[VOLATILE_WRITE](second.value.polishModel.get())
    assert.deepEqual(first.value.polishModel.get(), { provider: 'q', model: 'zoom' })

    const bad = Config['~standard'].validate({ polishModel: { provider: '' } })
    assert.ok(bad.issues.length > 0)
  })

  it('uses a pre-configured polishModel from Config validation immediately on boot', async () => {
    const model = fakeModel()
    const validated = Config['~standard'].validate({
      polishModel: { provider: 'q', model: 'zoom' },
    })
    assert.equal(validated.issues, undefined)
    const app = await boot({ model, config: validated.value })
    const catalog = await postRoute(app.route('.catalog'), '/api/dsh-chat-polish.catalog', {})
    assert.deepEqual(catalog.body.saved, { provider: 'q', model: 'zoom' })
    const { status } = await postPolish(app.polishRoute(), {
      text: '帮我看看这个',
      selection: { provider: 'p', model: 'm', effort: 'on' },
    })
    assert.equal(status, 200)
    assert.equal(model.calls.length, 1)
    assert.equal(model.calls[0].provider, 'q')
    assert.equal(model.calls[0].model, 'zoom')
    app.teardown()
  })

  it('turns off the generated settings form when Settings is present', async () => {
    const configured = []
    const policies = []
    const settings = {
      configure(presentation, owner) {
        configured.push(owner)
        const policy = { ...presentation }
        policies.push(policy)
        return () => {
          const index = policies.indexOf(policy)
          if (index >= 0) policies.splice(index, 1)
        }
      },
    }
    const app = await boot({ model: fakeModel(), settings })
    assert.deepEqual(policies, [{ auto: false }])
    assert.equal(configured.length, 1)
    app.teardown()
    assert.equal(policies.length, 0, 'the policy dies with the plugin')
  })
})

