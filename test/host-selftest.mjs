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

import {
  apply,
  computeStep2MaxTokens,
  Config,
  detachEdgeBlocks,
  detectDraftLanguage,
  extractHardFactAnchors,
  ensureClarifyLine,
  extractPastedBlocks,
  fastClassifyDraft,
  findMissingFactAnchors,
  fixPerspectiveInversion,
  inject,
  needsClarifyGate,
  needsFullDeaiLexicon,
  parsePrefixRoutedOutput,
  pickDraftTag,
  polishAutoRouteBlocks,
  polishBlocks,
  polishClassifyPrompt,
} from '../index.js'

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
async function boot({ model, config = null, editor = null, settings = null, timeoutMs, routingMode } = {}) {
  const { ctx, routes, disposers } = makeCtx(model, { editor, settings })
  // An editor stub carries the config whose volatile ref it commits into; a
  // bare `config` works when a test needs a pre-set value without an editor.
  const opts = {
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(routingMode !== undefined ? { routingMode } : {}),
  }
  apply(ctx, config ?? editor?.config ?? null, Object.keys(opts).length > 0 ? opts : undefined)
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
  onPolish = null,
  classifyText = 'STANDARD',
  classifyChunks = null,
  classifyStream = null,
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
  const classifyCalls = () => calls.filter((c) => c.system === polishClassifyPrompt())
  const polishCalls = () => calls.filter((c) => c.system !== polishClassifyPrompt())
  const stats = { resolveInfoCalls: 0, listModelsCalls: 0 }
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
    classifyCalls,
    polishCalls,
    stats,
    llm: {
      stream(options) {
        calls.push(options)
        const isClassify = options.system === polishClassifyPrompt()
        if (isClassify && classifyStream) return classifyStream(options)
        const polishIndex = polishCalls().length - 1
        const set = isClassify
          ? (classifyChunks ?? [{ type: 'text-delta', index: 0, text: classifyText }])
          : onPolish
            ? [{ type: 'text-delta', index: 0, text: onPolish(options, polishIndex) }]
            : chunksQueue === null
              ? chunks
              : chunksQueue[Math.min(polishIndex, chunksQueue.length - 1)]
        return (async function* () {
          if (throws) throw throws
          let index = 0
          for (const chunk of set) {
            yield chunk
            index += 1
            if (hangAfterFirstChunk && !isClassify && index === 1) {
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
        stats.listModelsCalls += 1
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
      selection: { provider: 'q', model: 'zoom', effort: 'on' },
    })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.text, '这个报错是什么意思?')
    // The session's own pick wins over the profile default...
    assert.equal(model.polishCalls()[0].provider, 'q')
    assert.equal(model.polishCalls()[0].model, 'zoom')
    // ...while thinking is turned off regardless of the session's effort.
    assert.equal(model.polishCalls()[0].reasoningEffort, 'off')
    // The polish instruction rides the user message; the system prompt is the
    // polish rule set, not some other task's.
    assert.match(model.polishCalls()[0].system, /polish a user's chat draft/i)
    const user = model.polishCalls()[0].messages[0].content.map((block) => block.text).join('')
    assert.match(user, /<draft>\n这个报错啥意思\n<\/draft>/)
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
    const content = model.polishCalls()[0].messages[0].content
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
    assert.equal(model.polishCalls()[0].provider, 'p')
    assert.equal(model.polishCalls()[0].model, 'm')
    app.teardown()
  })

  it('asks for the model\'s own off switch when the effort is automatic', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '帮我看看这个' })
    assert.equal(model.polishCalls()[0].reasoningEffort, 'off')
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
    assert.equal(model.polishCalls()[0].reasoningEffort, undefined)
    app.teardown()
  })

  // The composition is pinned STRUCTURALLY — which blocks, in what order — so
  // rewriting a rule cannot break it and a block that goes missing cannot pass
  // it.
  it('stacks the blocks the prompt is made of, in order, per layer', () => {
    assert.deepEqual(
      polishBlocks(false, 'conservative').map((block) => block.id),
      ['core', 'self-check', 'contract', 'layer', 'paste', 'deai'],
    )
    assert.deepEqual(
      polishBlocks(true, 'conservative').map((block) => block.id),
      ['core', 'self-check', 'contract', 'layer', 'paste', 'deai'],
    )
    assert.deepEqual(
      polishBlocks(false, 'standard').map((block) => block.id),
      ['core', 'self-check', 'contract', 'layer', 'paste', 'missing', 'deai'],
      'standard forbids adding robustness requirements, so no-actions stays on expand only',
    )
    assert.deepEqual(
      polishBlocks(false, 'expand').map((block) => block.id),
      ['core', 'self-check', 'contract', 'layer', 'no-actions', 'paste', 'missing', 'deai'],
    )
    assert.deepEqual(
      polishBlocks(true, 'standard').map((block) => block.id),
      ['core', 'self-check', 'contract', 'layer', 'paste', 'deai'],
      'an attachment may already answer the clarifying line, so that block is dropped',
    )
    assert.deepEqual(
      polishBlocks(true, 'expand').map((block) => block.id),
      ['core', 'self-check', 'contract', 'layer', 'no-actions', 'paste', 'deai'],
      'expand with attachments drops missing-info while keeping no-actions',
    )
  })

  it('sends exactly those blocks, in that order', async () => {
    const model = fakeModel({ classifyText: 'EXPAND' })
    const app = await boot({ model, routingMode: 'two-step' })
    await postPolish(app.polishRoute(), { text: '优化一下性能' })
    assert.equal(
      model.polishCalls()[0].system,
      polishBlocks(false, 'expand', {
        allowClarify: true,
        hasPaste: false,
        lang: 'zh',
        includeDeai: false,
      })
        .map((block) => block.text)
        .join('\n\n'),
      'the system prompt is the stacked blocks for the classified layer with on-demand trimming',
    )
    app.teardown()
  })

  // What each block has to SAY, one group per block, so a reworded rule fails
  // in the test that names it rather than somewhere it merely happens to sit.
  it('keeps each block saying the thing the prompt depends on', () => {
    const classify = polishClassifyPrompt()
    assert.match(classify, /sequential decision tree/)
    assert.match(classify, /Polite work requests with a question mark/)
    assert.match(classify, /-> EXPAND/)
    assert.match(classify, /重构这个函数：拆成两个、补上类型，行为不变" -> EXPAND/)
    assert.doesNotMatch(classify, /登录接口报 500 了帮我修一下/)
    assert.match(classify, /If still unsure, choose CONSERVATIVE/)

    const conservative = Object.fromEntries(polishBlocks(false, 'conservative').map((b) => [b.id, b.text]))
    assert.doesNotMatch(conservative.core, /polish and expand/i)
    assert.match(conservative.layer, /Layer: CONSERVATIVE/)
    assert.match(conservative.layer, /original audience, person, and tone/)
    assert.match(conservative.layer, /这个报错啥意思？/)
    assert.equal(conservative.missing, undefined)
    assert.equal(conservative['no-actions'], undefined)

    const standard = Object.fromEntries(polishBlocks(false, 'standard').map((b) => [b.id, b.text]))
    assert.match(standard.layer, /Layer: STANDARD/)
    assert.match(standard.layer, /without inventing file paths or values/)
    assert.match(standard.layer, /tentative\/exploratory phrasing/)
    assert.equal(standard['no-actions'], undefined)
    assert.match(standard.missing, /USER -> assistant/)
    assert.match(standard.missing, /发给我/)
    assert.match(standard.deai, /delve, seamlessly, leverage/)
    assert.match(standard['self-check'], /Generation invariants/)
    assert.match(standard['self-check'], /Every pasted block and placeholder stays byte-for-byte identical/)
    assert.match(standard.contract, /YOUR REPLY IS THE NEW DRAFT/)

    const expand = Object.fromEntries(polishBlocks(false, 'expand').map((b) => [b.id, b.text]))
    assert.match(expand.layer, /Layer: EXPAND/)
    assert.match(expand.layer, /at most 2 brief, task-specific/)
    assert.match(expand.layer, /never generic boilerplate/)
    assert.match(expand['no-actions'], /Adding a REQUIREMENT is allowed; adding an ACTION is not/)
    assert.match(expand['no-actions'], /deleting\/expiring logs/)
  })

  it('leaves the clarifying block out when the draft carries attachments', async () => {
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: '[S]\n请帮我看看这个。' }] })
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '帮我看看这个报错', attachments: true })
    const missing = polishBlocks(false, 'standard').find((block) => block.id === 'missing').text
    assert.ok(
      !model.polishCalls()[0].system.includes(missing),
      'an attachment may already answer the question this block would ask',
    )
    assert.match(model.polishCalls()[0].system, /Layer: STANDARD/)
    app.teardown()
  })

  it('routes Step 1 classification into isolated Step 2 prompts in two-step mode and falls back to conservative on unparseable output', async () => {
    for (const [raw, expectedLayer, marker] of [
      ['CONSERVATIVE', 'conservative', /Layer: CONSERVATIVE/],
      ['STANDARD', 'standard', /Layer: STANDARD/],
      ['EXPAND', 'expand', /Layer: EXPAND/],
      ['not sure maybe something else', 'conservative', /Layer: CONSERVATIVE/],
      ['', 'conservative', /Layer: CONSERVATIVE/],
    ]) {
      const model = fakeModel({ classifyText: raw })
      const app = await boot({ model, routingMode: 'two-step' })
      const { status } = await postPolish(app.polishRoute(), { text: '优化一下性能' })
      assert.equal(status, 200)
      assert.ok(model.classifyCalls().length >= 1)
      assert.equal(model.polishCalls().length, 1)
      assert.match(model.polishCalls()[0].system, marker)
      assert.equal(
        model.polishCalls()[0].system,
        polishBlocks(false, expectedLayer, {
          allowClarify: expectedLayer !== 'conservative',
          hasPaste: false,
          lang: 'zh',
          includeDeai: false,
        })
          .map((b) => b.text)
          .join('\n\n'),
      )
      app.teardown()
    }
  })

  it('uses single-pass prefix-committed routing on ambiguous drafts (1 LLM call, shared KV prefix, strips [C]/[S]/[E] cleanly)', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '[S]\n请帮我优化性能。开始前请先向我确认具体模块。' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '优化一下性能' })
    assert.equal(status, 200)
    assert.equal(model.classifyCalls().length, 0, 'single-pass must never fire a separate Step 1 call')
    assert.equal(model.polishCalls().length, 1)
    assert.equal(body.text, '请帮我优化性能。开始前请先向我确认具体模块。')
    const autoIds = polishAutoRouteBlocks(false, { allowClarify: true, hasPaste: false, lang: 'zh' }).map((b) => b.id)
    assert.deepEqual(autoIds.slice(0, 3), ['core', 'self-check', 'contract'], 'auto-route shares identical KV prefix')
    assert.match(model.polishCalls()[0].messages[0].content[0].text, /First line: \[C\], \[S\], or \[E\]/)
    app.teardown()

    // Empty body after [S] tag triggers empty-output fallback retry cleanly.
    const emptyAfterTag = fakeModel({
      chunksQueue: [
        [{ type: 'text-delta', index: 0, text: '[S]' }],
        [{ type: 'text-delta', index: 0, text: '[S]\n请帮我优化性能。' }],
      ],
    })
    const app2 = await boot({ model: emptyAfterTag })
    const res2 = await postPolish(app2.polishRoute(), { text: '优化一下性能' })
    assert.equal(res2.status, 200)
    assert.equal(res2.body.text, '请帮我优化性能。\n开始前请先向我确认缺失的具体信息。')
    assert.equal(emptyAfterTag.polishCalls().length, 2)
    app2.teardown()

    // Graceful pass-through if a model omits the prefix tag.
    assert.deepEqual(parsePrefixRoutedOutput('[C]\n这个报错是什么意思？'), {
      layer: 'conservative',
      text: '这个报错是什么意思？',
    })
    assert.deepEqual(parsePrefixRoutedOutput('直接输出正文'), {
      layer: null,
      text: '直接输出正文',
    })
  })

  it('sends masked placeholders, temperature 0, maxTokens 32, and off effort to the Step 1 classifier in two-step mode, while detaching tail code from Step 2', async () => {
    const codeBlock = '```js\nconsole.log(1)\n```'
    const model = fakeModel({
      classifyText: 'EXPAND',
      chunks: [{ type: 'text-delta', index: 0, text: '请帮我整理一下下面这段代码，并说明报错原因：' }],
    })
    const app = await boot({ model, routingMode: 'two-step' })
    const { status, body } = await postPolish(app.polishRoute(), { text: `把下面这段代码整理一下，顺便说下为什么会报错：\n${codeBlock}` })
    assert.equal(status, 200)
    assert.equal(body.text, `请帮我整理一下下面这段代码，并说明报错原因：\n${codeBlock}`)
    const classifyCall = model.classifyCalls()[0]
    assert.equal(classifyCall.temperature, 0)
    assert.equal(classifyCall.maxTokens, 32)
    assert.equal(classifyCall.reasoningEffort, 'off')
    const classifyUser = classifyCall.messages[0].content.map((b) => b.text).join('')
    assert.ok(!classifyUser.includes('console.log(1)'), 'classifier must see masked placeholders, not raw code')
    assert.ok(classifyUser.includes('[[DSH_PASTE_0]]'))
    const polishUser = model.polishCalls()[0].messages[0].content.map((b) => b.text).join('')
    assert.ok(!polishUser.includes('console.log(1)'), 'Step 2 must not receive raw detached code')
    assert.ok(!polishUser.includes('[[DSH_PASTE_0]]'), 'tail paste is detached so Step 2 never echoes a placeholder')
    assert.match(polishUser, /attached below this draft/)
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
    const { status, body } = await postPolish(app.polishRoute(), { text: '把这个按钮改小一点' })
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
    assert.equal(model.polishCalls().length, 2, 'the empty-output fallback runs once')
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
    const { status, body } = await postPolish(app.polishRoute(), { text: '把超时改成 30 秒' })
    assert.equal(status, 200)
    assert.equal(body.text, '一个清晰的请求')
    assert.equal(model.polishCalls()[0].reasoningEffort, 'off')
    assert.equal(model.polishCalls()[1].reasoningEffort, undefined)
    assert.equal(model.polishCalls()[1].maxTokens, 32768, 'the fallback caps the output itself')
    app.teardown()
  })

  it('ignores the session effort and turns thinking off when advertised, retrying without it on empty output', async () => {
    const model = fakeModel({
      chunksQueue: [[], [{ type: 'text-delta', index: 0, text: '好了' }]],
      modelInfo: { defaultMaxTokens: 100000, reasoning: { efforts: [{ id: 'light' }, { id: 'none' }] } },
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), {
      text: '把超时改成 30 秒',
      selection: { provider: 'p', model: 'm', effort: 'light' },
    })
    assert.equal(status, 200)
    assert.equal(body.text, '好了')
    assert.equal(model.polishCalls()[0].reasoningEffort, 'none')
    assert.equal(model.polishCalls()[1].reasoningEffort, undefined)
    assert.equal(model.polishCalls()[1].maxTokens, 32768)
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

  it('strips a standalone closing offer to keep adjusting, and preserves it when the original draft had one', async () => {
    const chatty = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '这个报错是什么意思?\n需要我再调整吗？' }],
    })
    const app1 = await boot({ model: chatty })
    const stripped = await postPolish(app1.polishRoute(), { text: '这个报错啥意思' })
    assert.equal(stripped.status, 200)
    assert.equal(stripped.body.text, '这个报错是什么意思?')
    app1.teardown()

    const faithful = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '请帮忙看一下配置。\n如需进一步调整请告诉我？' }],
    })
    const app2 = await boot({ model: faithful })
    const preserved = await postPolish(app2.polishRoute(), {
      text: '把超时改成 30 秒\n如需进一步调整请告诉我？',
    })
    assert.equal(preserved.status, 200)
    assert.equal(preserved.body.text, '请帮忙看一下配置。\n如需进一步调整请告诉我？')
    app2.teardown()
  })

  it('strips a standalone English closing offer unless the original draft ended with one', async () => {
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
    const stripped = await postPolish(app1.polishRoute(), { text: 'translate this text to French' })
    assert.equal(stripped.status, 200)
    assert.equal(stripped.body.text, 'Please explain this error.')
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
      text: 'translate this text to French\nLet me know if you need anything else.',
    })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.text, 'Could you review this PR?\nLet me know if you need anything else.')
    app2.teardown()
  })

  it('strips standalone chat preambles and rejects inline preambles or wrapper-only replies', async () => {
    const zhStandalone = await boot({
      model: fakeModel({
        chunks: [{ type: 'text-delta', index: 0, text: '好的，以下是润色后的版本：\n请检查这个接口的超时设置。' }],
      }),
    })
    const resZh = await postPolish(zhStandalone.polishRoute(), { text: '把接口超时改成 30 秒' })
    assert.equal(resZh.status, 200)
    assert.equal(resZh.body.text, '请检查这个接口的超时设置。')
    zhStandalone.teardown()

    const enStandalone = await boot({
      model: fakeModel({
        chunks: [{ type: 'text-delta', index: 0, text: 'Here is the polished version:\nPlease check the timeout config.' }],
      }),
    })
    const resEn = await postPolish(enStandalone.polishRoute(), { text: 'change timeout to 30 seconds' })
    assert.equal(resEn.status, 200)
    assert.equal(resEn.body.text, 'Please check the timeout config.')
    enStandalone.teardown()

    const inlinePreamble = await boot({
      model: fakeModel({
        chunks: [{ type: 'text-delta', index: 0, text: '好的，以下是润色后的版本：请检查接口超时。' }],
      }),
    })
    const resInline = await postPolish(inlinePreamble.polishRoute(), { text: '把接口超时改成 30 秒' })
    assert.equal(resInline.status, 502)
    assert.match(resInline.body.message, /chat preamble/)
    inlinePreamble.teardown()

    const offerOnly = await boot({
      model: fakeModel({
        chunks: [{ type: 'text-delta', index: 0, text: '需要我再调整吗？' }],
      }),
    })
    const resOfferOnly = await postPolish(offerOnly.polishRoute(), { text: '把接口超时改成 30 秒' })
    assert.equal(resOfferOnly.status, 502)
    assert.match(resOfferOnly.body.message, /offer to keep adjusting/)
    offerOnly.teardown()

    const preambleOnly = await boot({
      model: fakeModel({
        chunks: [{ type: 'text-delta', index: 0, text: '好的，以下是润色后的版本：' }],
      }),
    })
    const resPreambleOnly = await postPolish(preambleOnly.polishRoute(), { text: '把接口超时改成 30 秒' })
    assert.equal(resPreambleOnly.status, 502)
    assert.match(resPreambleOnly.body.message, /chat preamble/)
    preambleOnly.teardown()
  })

  it('strips outer <draft> tags if the model echoes them back', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '<draft>\n请帮我排查这个报错。\n</draft>' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '把超时改成 30 秒' })
    assert.equal(status, 200)
    assert.equal(body.text, '请帮我排查这个报错。')
    app.teardown()
  })

  it('detaches edge blocks verbatim and masks interleaved fenced code blocks with placeholders', async () => {
    const codeBlock = "```js\nconst money = '$& $$ $1';\n  if (a > b) {\n    return 1;\n  }\n```"
    const tildeBlock = '~~~\nline1\n  line2\n~~~'
    const draft = `帮我检查这段代码：\n${codeBlock}\n还有日志：\n${tildeBlock}`
    const model = fakeModel({
      chunks: [
        {
          type: 'text-delta',
          index: 0,
          text: '请帮我排查以下这段代码：\n[[DSH_PASTE_0]]\n以及这段日志：',
        },
      ],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: draft })
    assert.equal(status, 200)
    assert.equal(
      body.text,
      `请帮我排查以下这段代码：\n${codeBlock}\n以及这段日志：\n${tildeBlock}`,
    )
    const sentUser = model.polishCalls()[0].messages[0].content.map((b) => b.text).join('')
    assert.ok(!sentUser.includes(codeBlock), 'raw interleaved code block must not be sent to the model')
    assert.ok(!sentUser.includes(tildeBlock), 'raw tail code block must not be sent to the model')
    assert.ok(sentUser.includes('[[DSH_PASTE_0]]'), 'interleaved block keeps its inline placeholder')
    assert.ok(!sentUser.includes('[[DSH_PASTE_1]]'), 'tail block is detached without requiring a placeholder')
    app.teardown()
  })

  it('avoids placeholder collisions and rejects dropped, duplicated, or over-cap restored blocks', async () => {
    const codeBlock = '```txt\nhello\n```'
    const collisionModel = fakeModel({
      chunks: [
        {
          type: 'text-delta',
          index: 0,
          text: '保留 [[DSH_PASTE_0]] 并还原：\n[[DSH_PASTE_1_0]]\n然后检查结果。',
        },
      ],
    })
    const app1 = await boot({ model: collisionModel })
    const res1 = await postPolish(app1.polishRoute(), {
      text: `保留 [[DSH_PASTE_0]] 和代码：\n${codeBlock}\n然后检查`,
    })
    assert.equal(res1.status, 200)
    assert.equal(res1.body.text, `保留 [[DSH_PASTE_0]] 并还原：\n${codeBlock}\n然后检查结果。`)
    app1.teardown()

    const droppedModel = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '只剩文字，代码块没了。' }],
    })
    const app2 = await boot({ model: droppedModel })
    const res2 = await postPolish(app2.polishRoute(), { text: `看代码：\n${codeBlock}\n然后总结` })
    assert.equal(res2.status, 502)
    assert.equal(res2.body.code, 'model-output')
    app2.teardown()

    const duplicatedModel = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '[[DSH_PASTE_0]]\n[[DSH_PASTE_0]]' }],
    })
    const app3 = await boot({ model: duplicatedModel })
    const res3 = await postPolish(app3.polishRoute(), { text: `看代码：\n${codeBlock}\n然后总结` })
    assert.equal(res3.status, 502)
    assert.equal(res3.body.code, 'model-output')
    app3.teardown()

    const bigCode = '```txt\n' + 'x'.repeat(7900) + '\n```'
    const overCapModel = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '字'.repeat(150) }],
    })
    const app4 = await boot({ model: overCapModel })
    const res4 = await postPolish(app4.polishRoute(), { text: `看：\n${bigCode}` })
    assert.equal(res4.status, 502)
    assert.match(res4.body.message, /exceeds 8000 characters/)
    app4.teardown()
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

  it('accepts 8000 emoji code points and rejects 8001 without calling llm', async () => {
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: 'ok' }] })
    const app = await boot({ model })
    const ok = await postPolish(app.polishRoute(), { text: '😀'.repeat(8000) })
    assert.equal(ok.status, 200)
    const callsBefore = model.calls.length
    const tooLong = await postPolish(app.polishRoute(), { text: '😀'.repeat(8001) })
    assert.equal(tooLong.status, 400)
    assert.equal(model.calls.length, callsBefore)
    app.teardown()
  })

  it('never requests a thinking effort when no off switch is advertised (no low/minimal downgrade)', async () => {
    const lowModel = fakeModel({
      modelInfo: { reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'high' } },
    })
    const app1 = await boot({ model: lowModel, routingMode: 'two-step' })
    await postPolish(app1.polishRoute(), { text: '优化一下性能' })
    assert.equal(lowModel.classifyCalls()[0].reasoningEffort, undefined, 'no classify thinking budget is sent')
    assert.equal(lowModel.polishCalls()[0].reasoningEffort, undefined, 'no polish thinking budget is sent')
    app1.teardown()

    const minimalModel = fakeModel({
      modelInfo: { reasoning: { efforts: [{ id: 'low' }, { id: 'minimal' }], defaultEffort: 'low' } },
    })
    const app2 = await boot({ model: minimalModel })
    await postPolish(app2.polishRoute(), { text: '帮我改一下这句话' })
    assert.equal(minimalModel.polishCalls()[0].reasoningEffort, undefined)
    app2.teardown()

    const highOnlyModel = fakeModel({
      modelInfo: { reasoning: { efforts: [{ id: 'medium' }, { id: 'high' }], defaultEffort: 'high' } },
    })
    const app3 = await boot({ model: highOnlyModel })
    await postPolish(app3.polishRoute(), { text: '帮我改一下这句话' })
    assert.equal(highOnlyModel.polishCalls()[0].reasoningEffort, undefined)
    app3.teardown()
  })

  it('remembers when preferredEffort returns empty text and skips it in both Step 1 and Step 2 until config save', async () => {
    let polishAttempts = 0
    const model = fakeModel({
      onPolish(options) {
        polishAttempts += 1
        return options.reasoningEffort === 'off' ? '' : '润色结果'
      },
    })
    const app = await boot({ model, editor: makeEditor(), routingMode: 'two-step' })
    const r1 = await postPolish(app.polishRoute(), { text: '优化一下性能' })
    assert.equal(r1.status, 200)
    assert.equal(polishAttempts, 2)

    const r2 = await postPolish(app.polishRoute(), { text: '提升性能' })
    assert.equal(r2.status, 200)
    assert.equal(polishAttempts, 3, 'second polish skips the remembered failing effort')
    assert.equal(model.classifyCalls()[1].reasoningEffort, undefined, 'Step 1 also skips remembered failing effort')
    assert.equal(model.polishCalls()[2].reasoningEffort, undefined)
    assert.equal(model.polishCalls()[2].maxTokens, 32768, 'skips straight to the winning retry shape')

    await postRoute(app.route('.config'), '/api/dsh-chat-polish.config', { polishModel: null })
    await postPolish(app.polishRoute(), { text: '提高性能' })
    assert.equal(model.polishCalls()[3].reasoningEffort, 'off', 'config save clears empty-effort memory')
    app.teardown()

    // Step 1 empty-effort retry: if Step 1 returns empty under offEffort, it
    // retries with channel default and remembers the empty effort for Step 2.
    let step1Calls = 0
    const step1EmptyModel = fakeModel({
      classifyStream: async function* (options) {
        step1Calls += 1
        if (options.reasoningEffort === 'off') return
        yield { type: 'text-delta', index: 0, text: 'EXPAND' }
      },
      chunks: [{ type: 'text-delta', index: 0, text: '请优化性能。' }],
    })
    const appS1 = await boot({ model: step1EmptyModel, routingMode: 'two-step' })
    const resS1 = await postPolish(appS1.polishRoute(), { text: '优化一下性能' })
    assert.equal(resS1.status, 200)
    assert.equal(step1Calls, 2, 'Step 1 retries once when offEffort returns empty')
    assert.match(step1EmptyModel.polishCalls()[0].system, /Layer: EXPAND/, 'Step 1 retry preserves true layer instead of silently degrading to conservative')
    assert.equal(step1EmptyModel.polishCalls()[0].reasoningEffort, undefined, 'Step 2 immediately skips the effort Step 1 discovered was empty')
    appS1.teardown()
  })

  it('caps Step 1 maxTokens to 32 only when offEffort is actually sent, never starving reasoning or unknown models', async () => {
    for (const [label, modelInfo, expectedMax] of [
      ['high/medium only', { reasoning: { efforts: [{ id: 'medium' }, { id: 'high' }], defaultEffort: 'high' }, defaultMaxTokens: 100000 }, 4096],
      ['low/high without off switch', { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' }, defaultMaxTokens: 100000 }, 4096],
      ['always-on / empty efforts', { defaultMaxTokens: 100000 }, 4096],
      ['no metadata', null, undefined],
    ]) {
      const model = fakeModel({ classifyText: 'EXPAND', modelInfo })
      const app = await boot({ model, routingMode: 'two-step' })
      const { status } = await postPolish(app.polishRoute(), { text: '优化一下性能' })
      assert.equal(status, 200, label)
      assert.equal(model.classifyCalls()[0].maxTokens, expectedMax, label)
      app.teardown()
    }

    const model = fakeModel({
      onPolish(options) {
        return options.reasoningEffort === 'off' ? '' : '润色结果'
      },
    })
    const app = await boot({ model, routingMode: 'two-step' })
    await postPolish(app.polishRoute(), { text: '优化一下性能' })
    assert.equal(model.classifyCalls()[0].maxTokens, 32)
    await postPolish(app.polishRoute(), { text: '提升性能' })
    assert.equal(model.classifyCalls()[1].reasoningEffort, undefined)
    assert.equal(model.classifyCalls()[1].maxTokens, 4096)
    app.teardown()
  })

  it('preserves keep-alive on a clean 1-word Step 1 reply and early-aborts only when trailing text starts rambling', async () => {
    let cleanAborted = false
    const cleanModel = fakeModel({
      classifyStream: async function* ({ signal }) {
        signal.addEventListener('abort', () => { cleanAborted = true })
        yield { type: 'text-delta', index: 0, text: 'STANDARD' }
      },
    })
    const app1 = await boot({ model: cleanModel, routingMode: 'two-step' })
    const res1 = await postPolish(app1.polishRoute(), { text: '优化一下性能' })
    assert.equal(res1.status, 200)
    assert.equal(cleanAborted, false, 'clean 1-word reply must close naturally to preserve keep-alive')
    app1.teardown()

    let chunksRead = 0
    let rambleAborted = false
    const ramblingModel = fakeModel({
      classifyStream: async function* ({ signal }) {
        signal.addEventListener('abort', () => { rambleAborted = true })
        chunksRead += 1
        yield { type: 'text-delta', index: 0, text: 'STANDARD' }
        chunksRead += 1
        yield { type: 'text-delta', index: 0, text: '\nExplanation that wastes tokens' }
        chunksRead += 1
        yield { type: 'text-delta', index: 0, text: ' and should never be read.' }
      },
    })
    const app2 = await boot({ model: ramblingModel, routingMode: 'two-step' })
    const res2 = await postPolish(app2.polishRoute(), { text: '优化一下性能' })
    assert.equal(res2.status, 200)
    assert.equal(chunksRead, 2, 'aborts immediately on the first rambling chunk')
    assert.equal(rambleAborted, true)
    app2.teardown()
  })

  it('samples head and tail of drafts over 1000 chars without splitting UTF-16 surrogate pairs', async () => {
    const longDraft = '请帮我修改这段配置：' + 'a'.repeat(589) + '😀' + '填充内容'.repeat(300) + '😀' + 'b'.repeat(299)
    const model = fakeModel({ classifyText: 'EXPAND' })
    const app = await boot({ model, routingMode: 'two-step' })
    await postPolish(app.polishRoute(), { text: longDraft })
    const classifyUser = model.classifyCalls()[0].messages[0].content[0].text
    assert.ok(classifyUser.length < 1100)
    assert.ok(classifyUser.includes('请帮我修改这段配置：'))
    assert.ok(classifyUser.includes('b'.repeat(50)))
    assert.equal(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(classifyUser),
      false,
      'sliced draft must contain no lone surrogates',
    )
    app.teardown()
  })

  it('caches successful resolveModelInfo lookups across clicks and invalidates on config save or upstream failure', async () => {
    const model = fakeModel()
    const app = await boot({ model, editor: makeEditor() })
    await postPolish(app.polishRoute(), { text: '帮我改第一句' })
    await postPolish(app.polishRoute(), { text: '帮我改第二句' })
    assert.equal(model.stats.resolveInfoCalls, 1, 'second polish reuses cached capabilities')

    await postRoute(app.route('.config'), '/api/dsh-chat-polish.config', { polishModel: null })
    await postPolish(app.polishRoute(), { text: '帮我改第三句' })
    assert.equal(model.stats.resolveInfoCalls, 2, 'config save invalidates capability cache')
    app.teardown()

    let shouldThrow = true
    const flakyModel = fakeModel({
      onPolish() {
        if (shouldThrow) throw new Error('upstream reset')
        return '正常结果'
      },
    })
    const app2 = await boot({ model: flakyModel })
    const fail = await postPolish(app2.polishRoute(), { text: '帮我改这句' })
    assert.equal(fail.status, 503)
    shouldThrow = false
    const ok = await postPolish(app2.polishRoute(), { text: '帮我改这句' })
    assert.equal(ok.status, 200)
    assert.equal(flakyModel.stats.resolveInfoCalls, 2, 'upstream failure invalidates cached capabilities')
    app2.teardown()
  })

  it('does not cache failed resolveModelInfo lookups or unlisted pinned models', async () => {
    const failingInfo = fakeModel({ infoThrows: true })
    const app1 = await boot({ model: failingInfo })
    await postPolish(app1.polishRoute(), { text: '帮我改第一句' })
    await postPolish(app1.polishRoute(), { text: '帮我改第二句' })
    assert.equal(failingInfo.stats.resolveInfoCalls, 2, 'failed resolveModelInfo must not be cached')
    app1.teardown()

    const unlisted = fakeModel()
    const store = makeEditor()
    store.ref[VOLATILE_WRITE]({ provider: 'q', model: 'gone' })
    const app2 = await boot({ model: unlisted, config: store.config })
    const r1 = await postPolish(app2.polishRoute(), { text: '帮我改这句' })
    assert.equal(r1.status, 503)
    assert.equal(r1.body.code, 'model-unavailable')
    assert.equal(unlisted.calls.length, 0)
    app2.teardown()
  })

  it('serves repeated identical polish requests from the bounded LRU cache unless bypassCache is true, and validates bypassCache', async () => {
    let seq = 0
    const model = fakeModel({
      classifyText: 'STANDARD',
      onPolish() {
        seq += 1
        return `润色版 ${seq}`
      },
    })
    const app = await boot({ model })

    const bad = await postPolish(app.polishRoute(), { text: '帮我改下', bypassCache: 'yes' })
    assert.equal(bad.status, 400)

    const r1 = await postPolish(app.polishRoute(), { text: '帮我把按钮改成蓝色' })
    const r2 = await postPolish(app.polishRoute(), { text: '帮我把按钮改成蓝色' })
    assert.equal(r1.body.text, '润色版 1')
    assert.equal(r2.body.text, '润色版 1')
    assert.equal(model.polishCalls().length, 1, 'second identical polish hits cache')

    const r3 = await postPolish(app.polishRoute(), { text: '帮我把按钮改成蓝色', bypassCache: true })
    assert.equal(r3.status, 200)
    assert.equal(r3.body.text, '润色版 2')
    assert.equal(model.polishCalls().length, 2, 'bypassCache forces a fresh model call')

    const r4 = await postPolish(app.polishRoute(), { text: '帮我把按钮改成蓝色' })
    assert.equal(r4.body.text, '润色版 2', 'fresh bypassCache result updates the cache entry')
    assert.equal(model.polishCalls().length, 2)

    for (let i = 0; i < 32; i += 1) {
      await postPolish(app.polishRoute(), { text: `帮我改第 ${i} 条` })
    }
    const callsBeforeEvicted = model.polishCalls().length
    await postPolish(app.polishRoute(), { text: '帮我把按钮改成蓝色' })
    assert.equal(model.polishCalls().length, callsBeforeEvicted + 1, '33rd distinct entry evicted the oldest')
    app.teardown()
  })

  it('fast-classifies unambiguous questions, tasks, dotted filenames, and verification loops while abstaining on tricky negatives', async () => {
    assert.equal(fastClassifyDraft('这个报错是什么意思？', 0), 'conservative')
    assert.equal(fastClassifyDraft('请问这个报错是什么意思？', 0), 'conservative')
    assert.equal(fastClassifyDraft('为什么 CI 上第二次构建没有走缓存？', 0), 'conservative')
    assert.equal(fastClassifyDraft('How does Node.js event loop handle microtasks?', 0), 'conservative')
    assert.equal(fastClassifyDraft('为什么 app.py 在 v1.2.3 下报错？', 0), 'conservative')
    assert.equal(fastClassifyDraft('这个报错是啥意思？\n[[DSH_PASTE_0]]', 1), 'conservative')
    assert.equal(fastClassifyDraft('这个 JSON 样例是不是有问题：\n[[DSH_PASTE_0]]', 1), 'conservative')
    assert.equal(fastClassifyDraft('What is the difference between map and flatMap?', 0), 'conservative')

    assert.equal(fastClassifyDraft('能帮我把这个超时改成 30 秒吗？', 0), 'standard')
    assert.equal(fastClassifyDraft('这个接口能不能加个限流', 0), 'standard')
    assert.equal(fastClassifyDraft('帮我写个周报，包含本周进度和下周计划', 0), 'standard')
    assert.equal(fastClassifyDraft('把这个 JSON 里的 timeout 改成 1.5 秒：\n[[DSH_PASTE_0]]', 1), 'standard')

    assert.equal(fastClassifyDraft('改完跑一下测试确认没问题', 0), 'expand')
    assert.equal(fastClassifyDraft('把依赖升到最新，然后跑一遍测试', 0), 'expand')
    assert.equal(fastClassifyDraft('给这个 CLI 加 --dry-run，加完跑一遍示例确认输出对', 0), 'expand')
    assert.equal(fastClassifyDraft('跑一下测试', 0), 'expand')
    assert.equal(fastClassifyDraft('跑一下单测', 0), 'expand')
    assert.equal(fastClassifyDraft('跑一下 lint 看还有啥问题', 0), 'expand')
    assert.equal(fastClassifyDraft('Fix the CSV parser and run the tests', 0), 'expand')

    for (const draft of [
      '帮我解释一下我写的这段代码：\n[[DSH_PASTE_0]]',
      '把这段日志整理一下，顺便说下为什么会超时？',
      '我改完跑了一下测试，为什么还是报错？',
      '删掉多余的日志\n为什么 CI 上第二次构建没有走缓存？',
      '我只是顺口问下，别动代码\n改完跑一下测试确认没问题',
      'What is the difference between map and flatMap? Also generate a benchmark script?',
    ]) {
      assert.equal(fastClassifyDraft(draft, draft.includes('DSH_PASTE') ? 1 : 0), null, `must not fast-path: ${draft}`)
    }

    const model = fakeModel({ classifyText: 'STANDARD' })
    const app = await boot({ model })
    await postPolish(app.polishRoute(), { text: '这个报错是什么意思？' })
    assert.equal(model.classifyCalls().length, 0, 'fast-path must skip Step 1 LLM call')
    assert.match(model.polishCalls()[0].system, /Layer: CONSERVATIVE/)
    app.teardown()
  })

  it('masks unfenced stack traces, machine logs, and standalone JSON blocks without swallowing normal prose', () => {
    const stackDraft =
      'TypeError: Cannot read properties of undefined\n    at foo (src/foo.js:12:5)\n    at bar (src/bar.js:3:1)\n帮我看看'
    const pyDraft =
      '这段报错啥意思？\nTraceback (most recent call last):\n  File "app.py", line 42, in main\n    run()\nValueError: bad'
    const singleFrameDraft = '帮我修一下这个函数，报错在这：\n    at parse (src/a.ts:8:5)'
    const logDraft =
      '日志贴这，帮我找找哪一步卡住了：\n2024-01-01 start\n2024-01-01 step1 ok\n2024-01-01 step2 slow'
    const jsonDraft = '帮我检查配置：\n{\n  "timeout": 30,\n  "retry": 3\n}'
    const normalProse = '1. 第一步改配置：把超时改大\n2. 第二步看日志：确认有没有报错'
    const chineseSchedule = '2026-12-14 回归测试\n2026-12-15 正式上线发布'

    const s = extractPastedBlocks(stackDraft)
    assert.equal(s.blocks.length, 1)
    assert.ok(!s.text.includes('src/foo.js:12:5'))
    assert.ok(s.text.includes('帮我看看'))

    const py = extractPastedBlocks(pyDraft)
    assert.equal(py.blocks.length, 1)
    assert.ok(!py.text.includes('app.py'))

    const sf = extractPastedBlocks(singleFrameDraft)
    assert.equal(sf.blocks.length, 1)
    assert.ok(!sf.text.includes('src/a.ts:8:5'))

    const l = extractPastedBlocks(logDraft)
    assert.equal(l.blocks.length, 1)
    assert.ok(!l.text.includes('step2 slow'))

    const j = extractPastedBlocks(jsonDraft)
    assert.equal(j.blocks.length, 1)
    assert.ok(!j.text.includes('"timeout": 30'))

    assert.equal(extractPastedBlocks(normalProse).blocks.length, 0)
    assert.equal(extractPastedBlocks(chineseSchedule).blocks.length, 0)
  })

  it('short-circuits paste-only drafts without calling llm, while still failing loudly for unlisted pinned models', async () => {
    const onlyCode = '```js\nconst a = 1\n```'
    const model = fakeModel()
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: `${onlyCode}\r\n  ` })
    assert.equal(status, 200)
    assert.equal(body.text, onlyCode)
    assert.equal(model.classifyCalls().length, 0)
    assert.equal(model.polishCalls().length, 0)
    app.teardown()

    const store = makeEditor()
    store.ref[VOLATILE_WRITE]({ provider: 'gone', model: 'nope' })
    const app2 = await boot({ model: fakeModel(), config: store.config })
    const res2 = await postPolish(app2.polishRoute(), { text: onlyCode })
    assert.equal(res2.status, 503)
    assert.equal(res2.body.code, 'model-unavailable')
    app2.teardown()
  })

  it('caches pinned model listing across normalized cache hits and invalidates on config save or upstream failure', async () => {
    let shouldFail = false
    const model = fakeModel({
      onPolish() {
        if (shouldFail) throw new Error('upstream down')
        return '这个报错是什么意思？'
      },
    })
    const store = makeEditor()
    store.ref[VOLATILE_WRITE]({ provider: 'p', model: 'm' })
    const app = await boot({ model, editor: store })

    const r1 = await postPolish(app.polishRoute(), { text: '这个报错是什么意思？' })
    assert.equal(r1.status, 200)
    assert.equal(model.stats.listModelsCalls, 1)

    // Trailing whitespace + CRLF hits normalized polishCache and reuses listedModelsCache.
    const r2 = await postPolish(app.polishRoute(), { text: '这个报错是什么意思？\r\n  ' })
    assert.equal(r2.status, 200)
    assert.equal(model.stats.listModelsCalls, 1, 'cached hit must not re-await listModels')
    assert.equal(model.polishCalls().length, 1)

    // Upstream failure invalidates listedModelsCache so the next call re-checks.
    shouldFail = true
    const r3 = await postPolish(app.polishRoute(), { text: '另一个报错是什么意思？' })
    assert.equal(r3.status, 503)
    shouldFail = false
    await postPolish(app.polishRoute(), { text: '另一个报错是什么意思？' })
    assert.equal(model.stats.listModelsCalls, 2, 'upstream failure must invalidate listedModelsCache')

    // Saving config checks listModels once and seeds listedModelsCache with the
    // verified model, so the very next polish avoids a redundant listModels call.
    const beforeSave = model.stats.listModelsCalls
    await postRoute(app.route('.config'), '/api/dsh-chat-polish.config', {
      polishModel: { provider: 'q', model: 'zoom' },
    })
    await postPolish(app.polishRoute(), { text: '第三个报错是什么意思？' })
    assert.equal(model.stats.listModelsCalls, beforeSave + 1)
    app.teardown()
  })

  it('caps Step 2 maxTokens dynamically only when thinking is explicitly turned off, never starving reasoning models', async () => {
    assert.equal(computeStep2MaxTokens(10, 'conservative', 16384), 512)
    assert.equal(computeStep2MaxTokens(10, 'standard', 16384), 768)
    assert.equal(computeStep2MaxTokens(500, 'expand', 16384), 2250)

    const offModel = fakeModel({
      modelInfo: {
        defaultMaxTokens: 16384,
        reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'high' },
      },
    })
    const app1 = await boot({ model: offModel })
    await postPolish(app1.polishRoute(), { text: '这个报错是什么意思？' })
    const offCall = offModel.polishCalls()[0]
    assert.equal(offCall.reasoningEffort, 'off')
    assert.equal(offCall.temperature, 0.2)
    assert.ok(offCall.maxTokens >= 512 && offCall.maxTokens <= 1024, `expected bounded maxTokens, got ${offCall.maxTokens}`)
    app1.teardown()

    const reasoningModel = fakeModel({
      modelInfo: {
        defaultMaxTokens: 16384,
        reasoning: { efforts: [{ id: 'medium' }, { id: 'high' }], defaultEffort: 'high' },
      },
    })
    const app2 = await boot({ model: reasoningModel })
    await postPolish(app2.polishRoute(), { text: '这个报错是什么意思？' })
    const rCall = reasoningModel.polishCalls()[0]
    assert.equal(rCall.reasoningEffort, undefined)
    assert.equal(rCall.maxTokens, undefined, 'must not starve reasoning model with tight maxTokens')
    assert.equal(rCall.temperature, undefined, 'must omit temperature when thinking is not turned off')
    app2.teardown()
  })

  it('fast-classifies unambiguous conservative, standard, and expand drafts while abstaining on ambiguous or mixed-intent inputs', () => {
    for (const d of [
      '这个报错啥意思',
      '这个函数为什么返回 undefined？帮我解释下',
      '你觉得 Rust 和 Go 哪个适合写命令行工具？说说理由',
      '昨天说的那个分库方案还有没有别的坑？',
      '今天上线延后了，接口还有点问题，明天再发',
    ]) {
      assert.equal(fastClassifyDraft(d, 0), 'conservative', `expect conservative: ${d}`)
    }

    for (const d of [
      '把这段 SQL 改成用 JOIN，别用子查询',
      '把这个 README 翻译成英文',
      '写个正则提取日志里的时间戳，给我个例子',
      '把这个按钮改小一点，颜色换成蓝色',
      '帮我写个脚本批量重命名图片',
    ]) {
      assert.equal(fastClassifyDraft(d, 0), 'standard', `expect standard: ${d}`)
    }

    for (const d of [
      '写个批量重命名脚本：支持中文文件名，出错跳过继续，最后把没改成功的列出来',
      '写个爬虫：只抓列表页，失败重试三次，结果存 CSV',
      '重构这个函数：拆成两个、补上类型，行为不变，性能不能变差',
      '先跑一遍全量同步，跑完把耗时告诉我',
      '部署到 staging 验证一下登录流程',
    ]) {
      assert.equal(fastClassifyDraft(d, 0), 'expand', `expect expand: ${d}`)
    }

    for (const d of [
      '优化一下性能',
      '把这段日志整理一下，顺便说下为什么会超时？',
      '我改完跑了一下测试，为什么还是报错？',
      '删掉多余的日志\n为什么 CI 上第二次构建没有走缓存？',
      '我只是顺口问下，别动代码\n改完跑一下测试确认没问题',
      'What is the difference between map and flatMap? Also generate a benchmark script?',
    ]) {
      assert.equal(fastClassifyDraft(d, 0), null, `must abstain: ${d}`)
    }
    // Multi-line schedules, multi-line dev specs, and tentative work requests are handled directly.
    assert.equal(fastClassifyDraft('2026-12-14 回归测试\n2026-12-15 正式上线发布', 0), 'conservative')
    assert.equal(fastClassifyDraft('实现登录模块：\n1. 支持 OAuth\n2. 加频率限制\n3. 补单元测试', 0), 'expand')
    assert.equal(fastClassifyDraft('这个接口能不能加个限流', 0), 'standard')
    assert.equal(fastClassifyDraft('帮我看看这个报错', 0), 'standard')
  })

  it('deterministically gates POLISH_MISSING_INFO on workspace references and attachments while keeping it for underspecified tasks', () => {
    assert.equal(needsClarifyGate('优化一下性能', { layer: 'conservative', attachments: false, blockCount: 0 }), false)
    assert.equal(needsClarifyGate('优化一下性能', { layer: 'standard', attachments: true, blockCount: 0 }), false)

    for (const [text, layer] of [
      ['把这段 SQL 改成用 JOIN，别用子查询', 'standard'],
      ['把这个 README 翻译成英文', 'standard'],
      ['重构这个函数：拆成两个、补上类型，行为不变，性能不能变差', 'expand'],
      ['给这个 CLI 加 --dry-run，加完跑一遍示例确认输出对', 'expand'],
      ['改一下这个正则，它漏了带引号的情况：/^[a-z]+$/g', 'standard'],
      ['日志贴这，帮我找找哪一步卡住了：\n[[DSH_PASTE_0]]', 'standard'],
      ['这个登录接口能不能加个验证码？', 'standard'],
    ]) {
      assert.equal(
        needsClarifyGate(text, { layer, attachments: false, blockCount: text.includes('DSH_PASTE') ? 1 : 0 }),
        false,
        `must gate off: ${text}`,
      )
    }

    for (const [text, layer] of [
      ['优化一下性能', 'standard'],
      ['帮我写个脚本批量重命名图片', 'standard'],
      ['帮我给这个接口的错误处理补一下', 'standard'],
      ['帮我看看这个报错', 'standard'],
      ['弄一下那个导入的 bug', 'standard'],
      ['调一下这个参数，调完跑个基准看快没快', 'expand'],
    ]) {
      assert.equal(needsClarifyGate(text, { layer, attachments: false, blockCount: 0 }), true, `must gate on: ${text}`)
    }
  })

  it('guarantees one deterministic clarification line when the gate is open without duplicating model-written ones', async () => {
    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '请帮我排查一下内存占用偏高的问题。' }],
    })
    const app = await boot({ model })
    const { status, body } = await postPolish(app.polishRoute(), { text: '帮我排查一下内存占用偏高的问题' })
    assert.equal(status, 200)
    assert.equal(body.text, '请帮我排查一下内存占用偏高的问题。\n开始前请先向我确认缺失的具体信息。')
    app.teardown()

    const already = fakeModel({
      chunks: [
        {
          type: 'text-delta',
          index: 0,
          text: '请帮我排查一下内存占用偏高的问题。开始前请先向我确认要排查哪个服务。',
        },
      ],
    })
    const app2 = await boot({ model: already })
    const res2 = await postPolish(app2.polishRoute(), { text: '帮我排查一下内存占用偏高的问题' })
    assert.equal(res2.status, 200)
    assert.equal(res2.body.text, '请帮我排查一下内存占用偏高的问题。开始前请先向我确认要排查哪个服务。')
    app2.teardown()

    assert.equal(ensureClarifyLine('x', '已润色。', { allowClarify: false, lang: 'zh' }), '已润色。')
    assert.equal(
      ensureClarifyLine('x', 'Polished.', { allowClarify: true, lang: 'en' }),
      'Polished. Please confirm the unclear details with me before starting.',
    )
    // A confirmation-looking button label inside the body must not suppress the fallback line.
    const draftWithLabel = '帮我看看这个页面，找到“请确认订单”按钮为什么点不了'
    const polishedWithLabel = '请帮我看看这个页面，找到“请确认订单”按钮为什么点不了。'
    assert.equal(
      ensureClarifyLine(draftWithLabel, polishedWithLabel, { allowClarify: true, lang: 'zh' }),
      `${polishedWithLabel}\n开始前请先向我确认缺失的具体信息。`,
    )
  })

  it('aligns invariant prompt blocks as a shared KV prefix across layers and trims irrelevant blocks on demand', () => {
    assert.equal(detectDraftLanguage('把这个按钮改小一点，颜色换成蓝色'), 'zh')
    assert.equal(detectDraftLanguage('Fix the CSV parser and run the tests'), 'en')
    assert.equal(detectDraftLanguage('Fix this 接口 timeout issue'), 'mixed')

    const cIds = polishBlocks(false, 'conservative', { hasPaste: false, lang: 'zh', includeDeai: false }).map((b) => b.id)
    const sIds = polishBlocks(false, 'standard', { allowClarify: false, hasPaste: false, lang: 'zh', includeDeai: false }).map((b) => b.id)
    const eIds = polishBlocks(false, 'expand', { allowClarify: true, hasPaste: true, lang: 'zh', includeDeai: true }).map((b) => b.id)

    assert.deepEqual(cIds.slice(0, 3), ['core', 'self-check', 'contract'])
    assert.deepEqual(sIds.slice(0, 3), ['core', 'self-check', 'contract'])
    assert.deepEqual(eIds.slice(0, 3), ['core', 'self-check', 'contract'])

    assert.ok(!cIds.includes('paste'))
    assert.ok(!cIds.includes('deai'))
    assert.ok(!sIds.includes('missing'))
    assert.ok(eIds.includes('paste'))
    assert.ok(eIds.includes('missing'))
    assert.ok(eIds.includes('no-actions'))
    assert.ok(eIds.includes('deai'))

    const zhShort = polishBlocks(false, 'standard', { allowClarify: false, hasPaste: false, lang: 'zh', includeDeai: false })
    const zhText = zhShort.map((b) => b.text).join('\n\n')
    assert.ok(zhText.length < 1600, `expected trimmed prompt < 1600 chars, got ${zhText.length}`)

    const enProse = polishBlocks(false, 'conservative', { hasPaste: false, lang: 'en', includeDeai: true })
    const enText = enProse.map((b) => b.text).join('\n\n')
    assert.ok(enText.includes('delve, seamlessly, leverage'))
    assert.ok(!enText.includes('赋能'))

    assert.equal(needsFullDeaiLexicon('把这个按钮改小一点', 'standard'), false)
    assert.equal(needsFullDeaiLexicon('新版本全面赋能业务闭环，至关重要', 'conservative'), true)
    assert.equal(needsFullDeaiLexicon('A'.repeat(50), 'conservative'), true)
  })

  it('reuses skeleton cache across different pasted stack traces/code blocks and restores each new block verbatim', async () => {
    let calls = 0
    const model = fakeModel({
      classifyText: 'STANDARD',
      onPolish() {
        calls += 1
        return '请帮我看看下面这个报错：'
      },
    })
    const app = await boot({ model })
    const traceA = 'TypeError: Cannot read properties of undefined\n    at foo (src/a.js:10:2)'
    const traceB = 'ReferenceError: x is not defined\n    at bar (src/b.js:99:8)'

    const r1 = await postPolish(app.polishRoute(), { text: `帮我排查这个报错：\n${traceA}` })
    assert.equal(r1.status, 200)
    assert.equal(r1.body.text, `请帮我看看下面这个报错：\n${traceA}`)
    assert.equal(calls, 1)

    const r2 = await postPolish(app.polishRoute(), { text: `帮我排查这个报错：\n${traceB}` })
    assert.equal(r2.status, 200)
    assert.equal(r2.body.text, `请帮我看看下面这个报错：\n${traceB}`)
    assert.equal(calls, 1, 'second distinct stack trace with identical prose skeleton must hit cache in 0 LLM calls')

    // Different paste kind (code fence vs stack trace) must NOT collide with stack cache entry.
    const codeC = '```js\nconsole.log(42)\n```'
    const r3 = await postPolish(app.polishRoute(), { text: `帮我排查这个报错：\n${codeC}` })
    assert.equal(r3.status, 200)
    assert.equal(calls, 2, 'different paste kind keeps its own cache key')
    app.teardown()
  })

  it('extracts unified diffs, TS/Go/Rust diagnostics, shell transcripts, HTTP, YAML, and multi-line SQL without masking normal prose', () => {
    const diffDraft = '帮我看下这个改动：\ndiff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n-old\n+new'
    const tsDraft = '这两个报错怎么修：\nsrc/a.ts(12,5): error TS2322: Type string is not assignable\nsrc/b.ts(8,1): error TS2304: Cannot find name x'
    const goDraft = '分析下这个 panic：\ngoroutine 1 [running]:\nmain.go:42 +0x1a\n    main.go:10 +0x04'
    const shellDraft = '帮我看看为啥安装失败：\n$ npm install\nnpm ERR! code ERESOLVE'
    const httpDraft = '检查这个请求头：\nPOST /v1/chat HTTP/1.1\nHost: api.example.com\nContent-Type: application/json'
    const yamlDraft = '检查这段配置：\nserver:\n  port: 8080\n  timeout: 30s'
    const sqlDraft = '优化这条查询：\nSELECT id, name\nFROM users\nWHERE active = 1'

    for (const [label, draft, expectedKind] of [
      ['diff', diffDraft, 'diff'],
      ['ts', tsDraft, 'stack'],
      ['go', goDraft, 'stack'],
      ['shell', shellDraft, 'shell'],
      ['http', httpDraft, 'config'],
      ['yaml', yamlDraft, 'config'],
      ['sql', sqlDraft, 'code'],
    ]) {
      const ex = extractPastedBlocks(draft)
      assert.equal(ex.blocks.length, 1, `expected 1 block for ${label}`)
      assert.equal(ex.blocks[0].kind, expectedKind, `expected kind ${expectedKind} for ${label}`)
      const edge = detachEdgeBlocks(ex.text, ex.blocks)
      assert.equal(edge.tailBlocks.length, 1, `expected tail detach for ${label}`)
      assert.equal(edge.inlineBlocks.length, 0)
    }
  })

  it('repairs assistant-voice perspective inversions, strips stray outer quotes, rejects tier leaks, and repairs dropped hard technical facts', async () => {
    // 1. Perspective inversion stripped when allowClarify=false, normalized when allowClarify=true.
    assert.equal(
      fixPerspectiveInversion(
        '重构这个函数：拆成两个、补上类型',
        '请重构这个函数：拆成两个并补上类型。开始之前，请先把对应代码提供给我。',
        { allowClarify: false, lang: 'zh' },
      ),
      '请重构这个函数：拆成两个并补上类型。',
    )
    assert.equal(
      fixPerspectiveInversion(
        '帮我看看这个报错',
        '请帮我排查这个报错。\n请先提供完整的报错信息，确认后再开始排查。',
        { allowClarify: true, lang: 'zh' },
      ),
      '请帮我排查这个报错。\n开始前请先向我确认缺失的具体信息。',
    )

    // 2. Hard-fact anchor extraction & targeted 1-shot repair when model drops a CLI flag or regex.
    const anchors = extractHardFactAnchors('给这个 CLI 加 --dry-run，超时 30 秒，改一下 /^[a-z]+$/g')
    assert.ok(anchors.some((a) => a.raw === '--dry-run'))
    assert.ok(anchors.some((a) => a.raw === '/^[a-z]+$/g'))
    assert.ok(anchors.some((a) => a.kind === 'number'))
    assert.deepEqual(
      findMissingFactAnchors('给这个 CLI 加 --dry-run，重试 3 次', '请为这个 CLI 添加 --dry-run，重试三次。'),
      [],
      'Arabic/Chinese small numeral equivalence must not false-positive',
    )
    assert.deepEqual(
      findMissingFactAnchors('给这个 CLI 加 --dry-run', '请为这个 CLI 添加预览模式。'),
      ['--dry-run'],
    )

    let attempt = 0
    const repairModel = fakeModel({
      classifyText: 'STANDARD',
      onPolish() {
        attempt += 1
        return attempt === 1
          ? '请为这个 CLI 添加演练模式。'
          : '请为这个 CLI 添加 --dry-run 选项。'
      },
    })
    const app1 = await boot({ model: repairModel })
    const res1 = await postPolish(app1.polishRoute(), { text: '给这个 CLI 加 --dry-run' })
    assert.equal(res1.status, 200)
    assert.equal(res1.body.text, '请为这个 CLI 添加 --dry-run 选项。')
    assert.equal(attempt, 2, 'dropped hard flag triggers 1 targeted repair call')
    app1.teardown()

    // 3. Stray outer quote shell stripped; tier-name leak rejected as 502.
    const quotedApp = await boot({
      model: fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: '“这个报错是什么意思？”' }] }),
    })
    const resQ = await postPolish(quotedApp.polishRoute(), { text: '这个报错啥意思' })
    assert.equal(resQ.status, 200)
    assert.equal(resQ.body.text, '这个报错是什么意思？')
    quotedApp.teardown()

    const leakApp = await boot({
      model: fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: 'CONSERVATIVE: 这个报错是什么意思？' }] }),
    })
    const resLeak = await postPolish(leakApp.polishRoute(), { text: '这个报错啥意思' })
    assert.equal(resLeak.status, 502)
    assert.match(resLeak.body.message, /tier label/)
    leakApp.teardown()
  })

  it('handles max-tokens truncation with single relaxed retry, blocks double truncation, and maps TIMEOUT to 504', async () => {
    const truncOnce = fakeModel({
      modelInfo: {
        defaultMaxTokens: 16384,
        reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'high' },
      },
      chunksQueue: [
        [
          { type: 'text-delta', index: 0, text: '半截输出' },
          { type: 'finish', reason: { kind: 'max-tokens' } },
        ],
        [
          { type: 'text-delta', index: 0, text: '完整的润色输出。' },
          { type: 'finish', reason: { kind: 'stop' } },
        ],
      ],
    })
    const app1 = await boot({ model: truncOnce })
    const res1 = await postPolish(app1.polishRoute(), { text: '这个报错是什么意思？' })
    assert.equal(res1.status, 200)
    assert.equal(res1.body.text, '完整的润色输出。')
    assert.equal(truncOnce.polishCalls().length, 2)
    assert.equal(truncOnce.polishCalls()[1].maxTokens, 16384)
    app1.teardown()

    // Double truncation fails 502 and does not populate polishCache.
    const truncTwice = fakeModel({
      modelInfo: {
        defaultMaxTokens: 16384,
        reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'high' },
      },
      chunks: [
        { type: 'text-delta', index: 0, text: '半截' },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ],
    })
    const app2 = await boot({ model: truncTwice })
    const res2 = await postPolish(app2.polishRoute(), { text: '这个报错是什么意思？' })
    assert.equal(res2.status, 502)
    assert.equal(truncTwice.polishCalls().length, 2)
    const res2Again = await postPolish(app2.polishRoute(), { text: '这个报错是什么意思？' })
    assert.equal(res2Again.status, 502)
    assert.equal(truncTwice.polishCalls().length, 4, 'truncated output must never be cached')
    app2.teardown()

    // finish.reason.kind === 'error' with failure.code === 'TIMEOUT' maps to 504.
    const timeoutModel = fakeModel({
      chunks: [
        { type: 'finish', reason: { kind: 'error', failure: { code: 'TIMEOUT', message: 'upstream timeout' } } },
      ],
    })
    const app3 = await boot({ model: timeoutModel })
    const res3 = await postPolish(app3.polishRoute(), { text: '这个报错是什么意思？' })
    assert.equal(res3.status, 504)
    app3.teardown()
  })

  it('caps Step 2 extra calls to 1 via shared extraBudget even when repair encounters empty output', async () => {
    const model = fakeModel({
      modelInfo: {
        defaultMaxTokens: 16384,
        reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], defaultEffort: 'high' },
      },
      chunksQueue: [
        [{ type: 'text-delta', index: 0, text: '请添加该选项。' }], // drops --dry-run
        [{ type: 'text-delta', index: 0, text: '' }], // repair returns empty: must NOT trigger a 3rd call
      ],
    })
    const app = await boot({ model })
    const res = await postPolish(app.polishRoute(), { text: '给 CLI 加 --dry-run' })
    assert.equal(res.status, 200)
    assert.equal(res.body.text, '请添加该选项。')
    assert.equal(model.polishCalls().length, 2, 'repair call must not spawn an internal retry (<= 2 total Step 2 calls)')
    app.teardown()
  })

  it('strips single-line [C]/[S]/[E] tags with original guard and uses deterministic <draft_n> tags', async () => {
    assert.deepEqual(parsePrefixRoutedOutput('[C] 今天上线延后了'), {
      layer: 'conservative',
      text: '今天上线延后了',
    })
    assert.deepEqual(parsePrefixRoutedOutput('[S]: 请修改超时时间'), {
      layer: 'standard',
      text: '请修改超时时间',
    })
    assert.deepEqual(parsePrefixRoutedOutput('[C] 用户原有标签', '[C] 用户原有标签'), {
      layer: null,
      text: '[C] 用户原有标签',
    })

    assert.equal(pickDraftTag('普通草稿'), 'draft')
    assert.equal(pickDraftTag('包含 <draft> 标签'), 'draft_1')
    assert.equal(pickDraftTag('包含 <draft> 和 <draft_1>'), 'draft_2')

    const model = fakeModel({
      chunks: [{ type: 'text-delta', index: 0, text: '<draft_1>\n这个 <draft> 标签是什么意思？\n</draft_1>' }],
    })
    const app = await boot({ model })
    const res = await postPolish(app.polishRoute(), { text: '这个 <draft> 标签是什么意思？' })
    assert.equal(res.status, 200)
    assert.equal(res.body.text, '这个 <draft> 标签是什么意思？')
    const userMsg = model.polishCalls()[0].messages[0].content[0].text
    assert.match(userMsg, /^<draft_1>\n/)
    app.teardown()
  })

  it('checks numeric anchor boundaries, extracts Windows paths and ISO dates/times, and parses JSON in O(N)', () => {
    // 3 must not match 13 or 300; 二十 must not match 一百二十.
    assert.deepEqual(findMissingFactAnchors('重试 3 次', '重试 13 次'), ['3次'])
    assert.deepEqual(findMissingFactAnchors('重试 3 次', '重试 3 次'), [])
    assert.deepEqual(findMissingFactAnchors('等待 20 秒', '等待一百二十秒'), ['20秒'])

    const anchors = extractHardFactAnchors('检查 C:\\Users\\a\\b.ts 在 2026-12-01 14:30 的日志')
    const values = anchors.map((a) => a.raw)
    assert.ok(values.includes('C:\\Users\\a\\b.ts'), `missing Windows path in ${JSON.stringify(values)}`)
    assert.ok(values.includes('2026-12-01'), `missing ISO date in ${JSON.stringify(values)}`)
    assert.ok(values.includes('14:30'), `missing 24h time in ${JSON.stringify(values)}`)

    const bigJsonLines = ['请看这个 JSON：', '{']
    for (let i = 0; i < 200; i += 1) {
      bigJsonLines.push(`  "k${i}": { "v": ${i} }${i === 199 ? '' : ','}`)
    }
    bigJsonLines.push('}')
    const extracted = extractPastedBlocks(bigJsonLines.join('\n'))
    assert.equal(extracted.blocks.length, 1)
    assert.equal(extracted.blocks[0].kind, 'json')
  })

  it('invalidates caches on llm/adapters-updated and llm/models-updated and disposes listeners', async () => {
    const listeners = new Map()
    let offCount = 0
    const model = fakeModel()
    const routes = []
    const disposers = []
    const ctx = {
      effect(factory, label) {
        const d = factory()
        if (typeof d === 'function') disposers.push({ label, dispose: d })
        return d
      },
      connection: {
        fetch: {
          register(def) {
            routes.push(def)
            return () => {}
          },
        },
      },
      inject(_names, cb) {
        cb({
          llm: model.llm,
          agentDefaultModel: model.agentDefaultModel,
          on(event, fn) {
            listeners.set(event, fn)
            return () => {
              offCount += 1
              listeners.delete(event)
            }
          },
          effect(factory, label) {
            const d = factory()
            if (typeof d === 'function') disposers.push({ label, dispose: d })
            return d
          },
        })
      },
    }
    apply(ctx)
    assert.ok(listeners.has('llm/adapters-updated'))
    assert.ok(listeners.has('llm/models-updated'))
    const polish = routes.find((r) => r.path.endsWith('.polish'))
    await postPolish(polish, { text: '这个报错是什么意思？' })
    const before = model.stats.resolveInfoCalls
    listeners.get('llm/models-updated')('p')
    await postPolish(polish, { text: '第二个报错是什么意思？' })
    assert.equal(model.stats.resolveInfoCalls, before + 1)

    listeners.get('llm/adapters-updated')()
    await postPolish(polish, { text: '第三个报错是什么意思？' })
    assert.equal(model.stats.resolveInfoCalls, before + 2)

    for (const d of disposers) d.dispose()
    assert.equal(offCount, 2)
    assert.equal(listeners.size, 0)
  })

  it('validates richContext strictly and rejects invalid shapes with HTTP 400', async () => {
    const model = fakeModel()
    const app = await boot({ model })
    for (const bad of [
      'quote',
      ['quote'],
      { before: 'quote' },
      { before: ['file'] },
      { after: new Array(9).fill('quote') },
    ]) {
      const res = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: bad })
      assert.equal(res.status, 400, `expected 400 for richContext=${JSON.stringify(bad)}`)
    }
    assert.equal(model.calls.length, 0)

    const ok = await postPolish(app.polishRoute(), {
      text: '详细讲解',
      richContext: { before: ['ref', 'quote', 'ref'], after: ['quote'] },
    })
    assert.equal(ok.status, 200)
    const userMsg = model.polishCalls()[0].messages[0].content[0].text
    assert.match(userMsg, /external quoted passage and referenced item above and quoted passage below/)
    assert.doesNotMatch(userMsg, /\bpasted\b/i)
    app.teardown()
  })

  it('suppresses POLISH_MISSING_INFO and preserves invariant KV prefix when richContext is present', async () => {
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: '[S]\n请详细讲解。' }] })
    const app = await boot({ model })
    const { status } = await postPolish(app.polishRoute(), {
      text: '详细讲解',
      richContext: { before: ['quote'] },
    })
    assert.equal(status, 200)
    const call = model.polishCalls()[0]
    const missing = polishBlocks(false, 'standard').find((b) => b.id === 'missing').text
    assert.ok(!call.system.includes(missing), 'POLISH_MISSING_INFO must be omitted when richContext is present')
    const invariantPrefix = polishBlocks(false, 'standard')
      .slice(0, 3)
      .map((b) => b.text)
      .join('\n\n')
    assert.ok(call.system.startsWith(invariantPrefix), 'core/self-check/contract KV prefix must remain identical')
    const userMsg = call.messages[0].content[0].text
    assert.match(userMsg, /external quoted passage is already attached above this draft and kept separately/)
    assert.doesNotMatch(userMsg, /\bpasted\b/i)
    app.teardown()
  })

  it('isolates polishCache entries by richContext shape', async () => {
    const model = fakeModel({
      chunksQueue: [
        [{ type: 'text-delta', index: 0, text: '无上下文版' }],
        [{ type: 'text-delta', index: 0, text: '上方引用版' }],
        [{ type: 'text-delta', index: 0, text: '下方引用版' }],
      ],
    })
    const app = await boot({ model })
    const r1 = await postPolish(app.polishRoute(), { text: '详细讲解' })
    const r2 = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: { before: ['quote'] } })
    const r3 = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: { after: ['quote'] } })
    assert.equal(r1.body.text, '无上下文版\n开始前请先向我确认缺失的具体信息。')
    assert.equal(r2.body.text, '上方引用版')
    assert.equal(r3.body.text, '下方引用版')
    assert.equal(model.polishCalls().length, 3, 'different richContext shapes must not collide in polishCache')

    // Repeat of r2 hits cache.
    const r2Cached = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: { before: ['quote'] } })
    assert.equal(r2Cached.body.text, '上方引用版')
    assert.equal(model.polishCalls().length, 3)
    app.teardown()
  })

  it('validates richContext.quotes strictly, sanitizes and truncates on the Host (400 / 600 code points)', async () => {
    const model = fakeModel({ chunks: [{ type: 'text-delta', index: 0, text: '请详细讲解。' }] })
    const app = await boot({ model })
    for (const quotes of [
      'nope',
      new Array(9).fill({ position: 'before', text: 'a' }),
      [null],
      [[]],
      [{ position: 'middle', text: 'a' }],
      [{ position: 'before', text: 42 }],
      [{ position: 'before', text: 'a'.repeat(MAX_CHARS + 1) }],
    ]) {
      const res = await postPolish(app.polishRoute(), {
        text: '详细讲解',
        richContext: { before: ['quote'], quotes },
      })
      assert.equal(res.status, 400, `expected 400 for quotes=${JSON.stringify(quotes).slice(0, 60)}`)
    }
    assert.equal(model.calls.length, 0)

    const q1 = `\u0000\u0008  ${'😀'.repeat(500)}\uFFFC  `
    const q2 = `${'乙'.repeat(400)}`
    const ok = await postPolish(app.polishRoute(), {
      text: '详细讲解',
      richContext: {
        before: ['quote'],
        quotes: [
          { position: 'before', text: q1 },
          { position: 'after', text: q2 },
        ],
      },
    })
    assert.equal(ok.status, 200)
    const userMsg = model.polishCalls()[0].messages[0].content[0].text
    const wrapped = userMsg.match(/<ref_context>\n([\s\S]*?)\n<\/ref_context>/)
    assert.ok(wrapped, 'quote excerpts wrapped in <ref_context>')
    const body = wrapped[1]
    assert.doesNotMatch(body, /[\u0000-\u0008\uFFFC]/u)
    const parts = body.split('\n---\n')
    assert.equal(parts.length, 2)
    const p1 = parts[0].replace(/^\[Above\] /, '')
    const p2 = parts[1].replace(/^\[Below\] /, '')
    assert.ok(Array.from(p1).length <= 400, `Host single cap 400, got ${Array.from(p1).length}`)
    assert.ok(Array.from(p1).length + Array.from(p2).length <= 600)
    assert.ok(p2.length > 0)
    app.teardown()
  })

  it('renders read-only quote guardrails in user message, keeps rule 4 autoRoute-only, and leaves system KV prefix intact', async () => {
    const quoteText = '反向传播通过链式法则逐层计算梯度。'
    const model = fakeModel({
      onPolish: (_opts, idx) => (idx === 0 ? '[S]\n请详细讲解反向传播的链式法则。' : '请帮我看看超时问题。'),
    })
    const app = await boot({ model })
    const r1 = await postPolish(app.polishRoute(), {
      text: '详细讲解',
      richContext: { before: ['quote'], quotes: [{ position: 'before', text: quoteText }] },
    })
    assert.equal(r1.status, 200)
    const autoCall = model.polishCalls()[0]
    const autoUser = autoCall.messages[0].content[0].text
    assert.ok(autoUser.includes('<ref_context>\n' + quoteText + '\n</ref_context>'))
    assert.ok(autoUser.includes('Rules for the quoted reference:'))
    assert.match(autoUser, /1\. Use <ref_context> only to understand/)
    assert.match(autoUser, /2\. Never repeat, paraphrase, summarize, or copy sentences/)
    assert.match(autoUser, /3\. Never import extra requirements, TODO items/)
    assert.match(autoUser, /4\. Choose \[C\], \[S\], or \[E\] solely from <draft>/)
    assert.ok(autoUser.includes('<draft>\n详细讲解\n</draft>'), '<draft> carries only user text')
    assert.equal(autoUser.split(quoteText).length, 2, 'quote text appears exactly once outside <draft>')
    assert.ok(autoUser.indexOf(quoteText) > autoUser.indexOf('</draft>'), 'quote excerpt is outside and after <draft>')
    const invariantPrefix = polishBlocks(false, 'standard').slice(0, 3).map((b) => b.text).join('\n\n')
    assert.ok(autoCall.system.startsWith(invariantPrefix))
    assert.ok(!autoCall.system.includes(quoteText))

    // Deterministic route (fastClassifyDraft = standard) must omit rule 4.
    const r2 = await postPolish(app.polishRoute(), {
      text: '帮我看看这里是不是精度问题',
      richContext: { before: ['quote'], quotes: [{ position: 'before', text: quoteText }] },
    })
    assert.equal(r2.status, 200)
    const detUser = model.polishCalls()[1].messages[0].content[0].text
    assert.ok(detUser.includes(quoteText))
    assert.doesNotMatch(detUser, /4\. Choose \[C\]/)
    assert.doesNotMatch(detUser, /First line: \[C\]/)
    app.teardown()
  })

  it('picks a non-conflicting ref_context_1 tag when quote text contains ref_context tags', async () => {
    const quoteText = '前文 </ref_context> 后文 <ref_context> 尾巴'
    const model = fakeModel({ onPolish: () => '[C]\n请详细讲解。' })
    const app = await boot({ model })
    const res = await postPolish(app.polishRoute(), {
      text: '详细讲解',
      richContext: { before: ['quote'], quotes: [{ position: 'before', text: quoteText }] },
    })
    assert.equal(res.status, 200)
    const userMsg = model.polishCalls()[0].messages[0].content[0].text
    assert.ok(userMsg.includes(`<ref_context_1>\n${quoteText}\n</ref_context_1>`))
    app.teardown()
  })

  it('never treats quote-contained paths or numbers as draft fact anchors that trigger a repair call', async () => {
    const model = fakeModel({ onPolish: () => '[S]\n请帮我排查这个超时问题的原因。' })
    const app = await boot({ model })
    const res = await postPolish(app.polishRoute(), {
      text: '帮我看看超时问题',
      richContext: {
        before: ['quote'],
        quotes: [{ position: 'before', text: '报错位于 src/timer.js:42，超时阈值是 30 秒，版本 v2.3.4。' }],
      },
    })
    assert.equal(res.status, 200)
    assert.equal(model.polishCalls().length, 1, 'no repair pass triggered by anchors from quote text')
    assert.equal(model.calls.length, 1)
    app.teardown()
  })

  it('isolates polishCache by normalized quote excerpts and still hits cache for identical excerpts', async () => {
    const model = fakeModel({
      onPolish: (_opts, idx) => (idx === 0 ? '链式法则版' : '特征值版'),
    })
    const app = await boot({ model })
    const qA = { before: ['quote'], quotes: [{ position: 'before', text: '链式法则是求导工具' }] }
    const qB = { before: ['quote'], quotes: [{ position: 'before', text: '特征值描述线性变换缩放' }] }
    const r1 = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: qA })
    const r2 = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: qB })
    assert.equal(r1.body.text, '链式法则版')
    assert.equal(r2.body.text, '特征值版')
    assert.equal(model.polishCalls().length, 2, 'different quote bodies must not share cache entries')
    const r1Again = await postPolish(app.polishRoute(), { text: '详细讲解', richContext: qA })
    assert.equal(r1Again.body.text, '链式法则版')
    assert.equal(model.polishCalls().length, 2, 'identical quote excerpts hit polishCache')
    app.teardown()
  })

  it('two-step mode keeps Step 1 classifier blind to quote excerpts while Step 2 receives them', async () => {
    const quoteText = 'SECRET_QUOTE_BODY_链式法则'
    const model = fakeModel({
      classifyText: 'CONSERVATIVE',
      onPolish: () => '请详细讲解反向传播的链式法则。',
    })
    const app = await boot({ model, routingMode: 'two-step' })
    const res = await postPolish(app.polishRoute(), {
      text: '详细讲解',
      richContext: { before: ['quote'], quotes: [{ position: 'before', text: quoteText }] },
    })
    assert.equal(res.status, 200)
    assert.equal(model.classifyCalls().length, 1)
    assert.equal(model.polishCalls().length, 1)
    const step1User = model.classifyCalls()[0].messages[0].content[0].text
    const step2User = model.polishCalls()[0].messages[0].content[0].text
    assert.ok(!step1User.includes(quoteText), 'Step 1 prompt must not see quote excerpts')
    assert.ok(!step1User.includes('<ref_context>'))
    assert.ok(step2User.includes(quoteText), 'Step 2 prompt receives quote excerpts')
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

  it('polishes with the pinned model with thinking turned off, ignoring the session selection', async () => {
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
    assert.equal(model.classifyCalls().length, 0)
    assert.equal(model.polishCalls().length, 1)
    assert.equal(model.polishCalls()[0].provider, 'q')
    assert.equal(model.polishCalls()[0].model, 'zoom')
    assert.equal(model.polishCalls()[0].reasoningEffort, 'off')
    app.teardown()

    const noOffModel = fakeModel({
      modelInfo: { reasoning: { efforts: [{ id: 'light' }], defaultEffort: 'light' } },
    })
    const store2 = makeEditor()
    store2.ref[VOLATILE_WRITE]({ provider: 'q', model: 'zoom' })
    const app2 = await boot({ model: noOffModel, config: store2.config })
    const res2 = await postPolish(app2.polishRoute(), {
      text: '帮我看看这个',
      selection: { provider: 'p', model: 'm', effort: 'light' },
    })
    assert.equal(res2.status, 200)
    assert.equal(noOffModel.polishCalls()[0].reasoningEffort, undefined)
    app2.teardown()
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
    assert.equal(model.polishCalls()[0].provider, 'p')
    assert.equal(model.polishCalls()[0].model, 'm')
    assert.equal(model.polishCalls()[0].reasoningEffort, undefined)

    // No selection: the profile default, and the automatic off hint.
    const fallbackModel = fakeModel()
    const fallback = await boot({ model: fallbackModel })
    await postPolish(fallback.polishRoute(), { text: '帮我看看这个' })
    assert.equal(fallbackModel.polishCalls()[0].provider, 'p')
    assert.equal(fallbackModel.polishCalls()[0].model, 'm')
    assert.equal(fallbackModel.polishCalls()[0].reasoningEffort, 'off')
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
    assert.equal(model.classifyCalls().length, 0)
    assert.equal(model.polishCalls().length, 1)
    assert.equal(model.polishCalls()[0].provider, 'q')
    assert.equal(model.polishCalls()[0].model, 'zoom')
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

