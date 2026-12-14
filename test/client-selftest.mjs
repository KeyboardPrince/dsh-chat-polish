/**
 * dsh-chat-polish — Client half behaviour test.
 *
 * Loads the REAL client.js through a stub `window.__ModuleLoader__` and the
 * REAL React, then exercises the two surfaces it registers: the composer seat
 * (the sparkle button and its undo) and the detail-page model picker. The
 * risks worth catching here are
 * component-lifetime ones that only appear on a re-render — hook order across
 * an empty draft, the undo offer dying on the next edit, an abort reaching the
 * in-flight request — which is exactly what a pure-module test cannot see.
 *
 * WHAT THE STUB HAS TO HONOUR:
 *
 *   - `load({ id, factory })` runs the factory with a `require` table supplying
 *     React. client.js imports nothing else from the module table.
 *   - The plugin object declares `inject: ['slots', 'locale']` and registers
 *     the composer seat inside `apply`; the stubs record what was registered so
 *     the test can render the recorded component. A settings-page registration
 *     is a failure, not a fixture.
 *   - `t` arrives as a plain prop; the stub renders with the plugin's own zh
 *     dictionary so the assertions read the copy the user actually sees.
 *
 * DEPENDENCIES ARE OPTIONAL: `react`, `react-dom` and `jsdom` are
 * devDependencies, and a bundle installed into a profile never installs them.
 * When they are missing the suite SKIPS with an actionable message instead of
 * failing, so `node --test` stays green on a bare checkout.
 *
 * Run this file alone with: node --test test/client-selftest.mjs
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))

// Tells React that act() drives the environment; without it React warns and
// batches updates differently, which can hide the very re-render under test.
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** The optional test dependencies, or null when they are not installed. */
const deps = await (async () => {
  try {
    const React = (await import('react')).default
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react-dom/test-utils')
    const { JSDOM } = await import('jsdom')
    return { React, createRoot, act, JSDOM }
  } catch {
    return null
  }
})()

const skip = deps === null
  ? 'needs devDependencies (react, react-dom, jsdom): run `npm install` first'
  : false

/** act() from the shared dependency load, for direct use inside test bodies. */
const { act } = deps ?? {}

const POLISH_ROUTE = 'api/dsh-chat-polish.polish'
const CATALOG_ROUTE = 'api/dsh-chat-polish.catalog'
const CONFIG_ROUTE = 'api/dsh-chat-polish.config'

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  }
}

/** The inline style of an element, as the browser serializes it. */
const styleOf = (element) => element.getAttribute('style') ?? ''

/**
 * Load client.js into a fresh jsdom, apply it, and keep the result.
 *
 * This mounts no page: the settings page is gone, and the composer seat is
 * mounted separately by `mountIcon` from the registration recorded here.
 * Everything the tests need hangs off the returned object: the requests the
 * stubbed fetch saw, the recorded slot registrations (the composer seat is
 * rendered from one of them), and the notice store the seat's notify writes
 * into. Applying asserts that no settings-page entry was registered.
 */
async function loadClient({ fetchImpl } = {}) {
  const { React, act, JSDOM } = deps

  // A fresh DOM per mount: these tests are about lifetime, and a shared
  // document would let a previous test's tree leak into the next.
  const dom = new JSDOM('<!doctype html>', { pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document

  // jsdom has no layout engine, so the document element reports a ZERO-size
  // layout viewport while `window.innerWidth/innerHeight` report jsdom's
  // default 1024x768; report the same box here instead of a degenerate one.
  for (const [key, size] of [['clientWidth', 'innerWidth'], ['clientHeight', 'innerHeight']]) {
    Object.defineProperty(dom.window.document.documentElement, key, {
      configurable: true,
      value: dom.window[size],
    })
  }

  // React's IE-era input polyfill calls `detachEvent` whenever focus moves
  // under jsdom (which fires no native input events), and the throw drowns an
  // otherwise green run. Real browsers never take that branch.
  dom.window.HTMLElement.prototype.attachEvent ??= () => {}
  dom.window.HTMLElement.prototype.detachEvent ??= () => {}

  const requests = []

  globalThis.fetch = (url, options) => {
    requests.push({ url: String(url), options })
    if (fetchImpl !== undefined) return fetchImpl(url, options)
    return Promise.resolve(jsonResponse({ ok: true, text: 'polished' }))
  }

  // The module table: client.js asks for 'react' and nothing else.
  let registered = null
  const registeredSections = []
  dom.window.__ModuleLoader__ = {
    load({ id, factory }) {
      registered = { id, exports: factory((name) => {
        if (name === 'react') return React
        throw new Error(`unexpected module: ${name}`)
      }) }
    },
  }

  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  // Evaluate the real file in a function scope so its `window.__ModuleLoader__`
  // call sees the stub installed above.
  new Function('window', source)(dom.window)

  assert.ok(registered, 'client.js must register itself with __ModuleLoader__')
  const plugin = registered.exports
  assert.deepEqual(plugin.inject, ['slots', 'locale'])

  // Stubs for the two services the Client half injects.
  const locale = {
    _dicts: {},
    register(ns, language, dict) {
      this._dicts[`${ns}:${language}`] = dict
      return () => {}
    },
    bind(ns) {
      return (key) => {
        const dict = this._dicts[`${ns}:zh`] ?? this._dicts[`${ns}:en`]
        return dict?.[key] ?? key
      }
    },
  }
  const slots = {
    inject(name, factory) {
      // The real slots.inject runs its callback through ctx.effect, and cordis
      // effect bodies receive NO arguments — a factory that expects a scope
      // parameter would read `undefined` in production.
      factory()
      return () => {}
    },
    register(spec, Component) {
      registeredSections.push({ spec, Component })
      return () => {}
    },
  }
  // Root conversation service shape used by the notify route: `input.shell(id)`
  // is the id-addressed shell face. Each session shell carries a notices store
  // shaped like the real snapshot store: notify stamps a monotonic seq, set()
  // replaces the whole value (null clears the bar), getSnapshot reads it back.
  const notified = []
  const noticeStores = new Map()
  function noticeStoreFor(id) {
    if (!noticeStores.has(id)) noticeStores.set(id, { seq: 0, value: null })
    return noticeStores.get(id)
  }
  const conversationService = {
    input: {
      shell(id) {
        if (id === 'session-gone') throw new Error('resolved no binding')
        const store = noticeStoreFor(id)
        return {
          notify: (level, text) => {
            notified.push({ id, level, text })
            store.seq += 1
            store.value = { level, text, seq: store.seq }
          },
          notices: {
            set: (value) => {
              store.value = value
            },
            getSnapshot: () => store.value,
          },
        }
      },
    },
  }
  plugin.apply({
    locale,
    slots,
    effect: (factory) => factory(),
    get(name) {
      return name === 'conversation' ? conversationService : undefined
    },
  })

  assert.equal(
    registeredSections.filter((entry) => entry.spec.name === 'settings.section').length,
    0,
    'the plugin must not register a settings page',
  )
  assert.equal(
    registeredSections.filter((entry) => entry.spec.name === 'conversation.input.right').length,
    1,
    'expected exactly one composer seat',
  )
  const seatSpec = registeredSections.find((entry) => entry.spec.name === 'conversation.input.right').spec

  // The seat's notify routes through the conversation service's id-addressed
  // shell face, survives a dead session, and — the regression this pins —
  // never touches a `scope` argument: slots.inject callbacks receive none.
  {
    const routed = seatSpec.inject('session-1')
    assert.equal(typeof routed.notify, 'function', 'inject(sessionId) must provide notify')
    routed.notify('error', '润色失败')
    assert.deepEqual(notified, [{ id: 'session-1', level: 'error', text: '润色失败' }])
    seatSpec.inject('session-gone').notify('error', 'lost')
    assert.equal(notified.length, 1, 'a dead session must not throw out of notify')
  }

  const t = (key, values) => {
    const dict = locale._dicts['dsh-chat-polish:zh'] ?? {}
    const raw = dict[key] ?? key
    return String(raw).replace(/\{(\w+)\}/g, (match, name) =>
      values && Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match,
    )
  }
  const flush = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
  }

  return { dom, requests, registeredSections, noticeStores, flush, t }
}

/**
 * Mount the composer seat from its own registration, under a fake input store.
 *
 * `modelSelection` is what the real `useProjection('modelSelection')` delivers:
 * the projection VIEW `{ lastUsed, next }`, NOT the unwrapped selection — the
 * component must unwrap `next ?? lastUsed` itself.
 *
 */
async function mountIcon({
  draft = '',
  modelSelection = null,
  refuseInsert = false,
  fetchImpl,
  attachments = [],
} = {}) {
  const base = await loadClient({
    fetchImpl: fetchImpl ?? (() => Promise.resolve(jsonResponse({ ok: true }))),
  })
  const entry = base.registeredSections.find((e) => e.spec.name === 'conversation.input.right')
  const Seat = entry.Component

  // The seat gets its own container: loadClient leaves the jsdom document
  // empty, so this is the only React tree in it.
  const iconContainer = base.dom.window.document.createElement('div')
  base.dom.window.document.body.appendChild(iconContainer)

  // A minimal input store shaped like the real one: a CACHED snapshot
  // (useSyncExternalStore requires a stable identity between reads), a
  // subscribe that notifies on change, and an update that swaps the snapshot.
  // The snapshot carries `draftRev` like the real compose() state, and the
  // action face models both apply paths: the full-span insertText (own undo
  // step, rev-checked, span-mapped) and the setDraft fallback.
  let rev = 7
  let snapshot = { draft, draftRev: rev, attachmentIds: [...attachments] }
  const listeners = new Set()
  const getSnapshot = () => snapshot
  const subscribe = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const update = (text) => {
    rev += 1
    snapshot = { draft: text, draftRev: rev, attachmentIds: [...attachments] }
    listeners.forEach((l) => l())
  }
  const useInput = (selector) =>
    deps.React.useSyncExternalStore(subscribe, () => selector(getSnapshot()))
  const applied = []
  const insertCalls = []
  const setDraftCalls = []
  const notices = []
  const props = {
    t: base.t,
    useInput,
    inputActions: {
      captureInsertion: () => ({
        start: snapshot.draft.length,
        end: snapshot.draft.length,
        draftRev: snapshot.draftRev,
      }),
      insertText: (text, span) => {
        insertCalls.push({ text, span })
        if (refuseInsert) return false
        if (span.draftRev !== snapshot.draftRev) return false
        if (span.start !== 0 || span.end !== snapshot.draft.length) return false
        applied.push(text)
        update(text)
        return true
      },
      setDraft: (text) => {
        setDraftCalls.push(text)
        applied.push(text)
        update(text)
      },
    },
    useProjection: (key, selector) => (key === 'modelSelection' ? selector(modelSelection) : selector(undefined)),
    notify: (level, text) => notices.push({ level, text }),
  }
  let renders = 0
  const CountedSeat = (p) => {
    renders += 1
    return Seat(p)
  }
  const root = deps.createRoot(iconContainer)
  const render = () =>
    deps.act(() => {
      root.render(deps.React.createElement(CountedSeat, props))
    })
  render()
  await base.flush()

  const icon = {
    ...base,
    props,
    container: iconContainer,
    notices,
    applied,
    insertCalls,
    setDraftCalls,
    // act-wrapped so a test that edits the draft does not trip React's
    // outside-act warning (the store notifies synchronously).
    setDraft: (text) => deps.act(() => update(text)),
    get draftNow() {
      return snapshot.draft
    },
    get polishButton() {
      return [...iconContainer.querySelectorAll('button')].find((b) =>
        ['AI 润色', '润色中…（再点一次取消）'].includes(b.getAttribute('aria-label')),
      )
    },
    get undoButton() {
      return [...iconContainer.querySelectorAll('button')].find((b) =>
        b.getAttribute('aria-label') === '撤销润色',
      )
    },
    rerender: render,
    renderCount: () => renders,
    clickPolish: () =>
      deps.act(async () => {
        icon.polishButton.dispatchEvent(new base.dom.window.MouseEvent('click', { bubbles: true }))
      }),
    clickUndo: () =>
      deps.act(async () => {
        icon.undoButton.dispatchEvent(new base.dom.window.MouseEvent('click', { bubbles: true }))
      }),
    unmountIcon: () => deps.act(() => root.unmount()),
  }
  return icon
}

/**
 * Mount the detail-page model picker from its own registration.
 *
 * The `plugins.bundle.config` component is rendered with the owner props the
 * Plugins page passes (`{ view: 'page' }`, and no host-owned form — the control
 * saves through its own route) plus the locale thunk `t`. It drives the catalog
 * read and the config write through `fetch`, so `catalogImpl` and `configImpl`
 * route those two document-relative routes while `loadClient` records every
 * request the stubbed fetch saw.
 */
async function mountConfig({ catalogImpl, configImpl } = {}) {
  const base = await loadClient({
    fetchImpl: (url, options) => {
      const target = String(url)
      if (target.endsWith(CATALOG_ROUTE)) {
        return catalogImpl
          ? catalogImpl(url, options)
          : Promise.resolve(jsonResponse({ ok: true, groups: [], saved: null }))
      }
      if (target.endsWith(CONFIG_ROUTE)) {
        return configImpl
          ? configImpl(url, options)
          : Promise.resolve(jsonResponse({ ok: true, saved: null }))
      }
      return Promise.resolve(jsonResponse({ ok: true }))
    },
  })
  const entry = base.registeredSections.find((e) => e.spec.name === 'plugins.bundle.config')
  assert.ok(entry, 'the plugin must register the bundle config')
  const Config = entry.Component

  const container = base.dom.window.document.createElement('div')
  base.dom.window.document.body.appendChild(container)
  const root = deps.createRoot(container)
  const render = () =>
    deps.act(() => {
      root.render(deps.React.createElement(Config, { view: 'page', t: base.t }))
    })
  render()
  await base.flush()

  const click = (element) =>
    deps.act(async () => {
      element.dispatchEvent(new base.dom.window.MouseEvent('click', { bubbles: true }))
    })

  return {
    ...base,
    container,
    render,
    click,
    get trigger() {
      return container.querySelector('[data-model-trigger]')
    },
    get saveButton() {
      return container.querySelector('[data-model-save]')
    },
    get errorLine() {
      return container.querySelector('[data-model-error]')
    },
    get menu() {
      return container.querySelector('[data-model-menu]')
    },
    get searchInput() {
      return container.querySelector('[data-model-search]')
    },
    get emptyState() {
      return container.querySelector('[data-model-empty]')
    },
    rows: () => [...container.querySelectorAll('[data-model-row]')],
    rowByText: (text) =>
      [...container.querySelectorAll('[data-model-row]')].find((row) => row.textContent.includes(text)),
    unmountConfig: () => deps.act(() => root.unmount()),
  }
}

describe('plugin registration', { skip }, () => {
  it('registers the composer seat and the bundle config, never a settings page', async () => {
    const base = await loadClient()
    const names = base.registeredSections.map((entry) => entry.spec.name)
    assert.deepEqual(
      [...names].sort(),
      ['conversation.input.right', 'plugins.bundle.config'],
      "the plugin's surfaces are the composer seat and the detail-page picker",
    )
    assert.equal(names.includes('settings.section'), false, 'the plugin must not register a settings page')
    // The bundle config is keyed by the package name so it lands on this
    // bundle's own detail page (the owner dispatches `entryKey` = pkg.name).
    const configSpec = base.registeredSections.find((e) => e.spec.name === 'plugins.bundle.config').spec
    assert.equal(configSpec.key, 'dsh-chat-polish')
  })
})

describe('composer seat', { skip }, () => {
  it('draws both sparkles solid, and marks hover with the chip colour', async () => {
    const icon = await mountIcon({ draft: '写个脚本' })
    const glyphs = () => [...icon.polishButton.querySelectorAll('path')]
    assert.equal(glyphs().length, 2, 'a big sparkle and its companion')
    for (const glyph of glyphs()) assert.equal(glyph.getAttribute('fill'), 'currentColor')
    assert.match(icon.polishButton.getAttribute('style'), /label-secondary/, 'quiet at rest')
    await deps.act(async () => {
      icon.polishButton.dispatchEvent(new icon.dom.window.MouseEvent('mouseover', { bubbles: true }))
    })
    assert.match(icon.polishButton.getAttribute('style'), /label-primary/, 'hovering deepens it')
    icon.unmountIcon()
  })

  it('renders the seat only while the draft has text', async () => {
    const icon = await mountIcon({ draft: '' })
    assert.equal(icon.polishButton ?? null, null)
    icon.setDraft('帮我看看')
    await icon.flush()
    assert.ok(icon.polishButton, 'the seat appears once the draft has text')
    icon.setDraft('')
    await icon.flush()
    assert.equal(icon.polishButton ?? null, null, 'an empty draft hides the seat again')
    icon.unmountIcon()
  })

  it('sends the draft and the session selection, then replaces the draft', async () => {
    const bodies = []
    const icon = await mountIcon({
      draft: '帮我看看',
      modelSelection: {
        lastUsed: { provider: 'q', model: 'zoom', reasoningEffort: 'high' },
        next: null,
      },
      fetchImpl: (url, options) => {
        if (String(url).endsWith(POLISH_ROUTE)) {
          bodies.push(JSON.parse(options.body))
          return Promise.resolve(jsonResponse({ ok: true, text: '请帮我看看这个问题，谢谢。' }))
        }
        return Promise.resolve(jsonResponse({ ok: true }))
      },
    })
    await icon.clickPolish()
    await icon.flush()

    assert.equal(bodies.length, 1)
    assert.equal(bodies[0].text, '帮我看看')
    assert.deepEqual(
      bodies[0].selection,
      { provider: 'q', model: 'zoom', effort: 'high' },
      'the raw {lastUsed, next} view must be unwrapped to a selection',
    )
    assert.deepEqual(icon.applied, ['请帮我看看这个问题，谢谢。'])
    assert.equal(icon.setDraftCalls.length, 0, 'the apply rides the span insert, not setDraft')
    assert.deepEqual(icon.insertCalls[0].span, { start: 0, end: '帮我看看'.length, draftRev: 7 })
    assert.ok(icon.undoButton, 'the undo arrow appears after a replace')
    icon.unmountIcon()
  })

  it('falls back to setDraft when the editor refuses the span insert', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      refuseInsert: true,
      fetchImpl: (url) =>
        String(url).endsWith(POLISH_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, text: '一个清晰的请求' }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    await icon.clickPolish()
    await icon.flush()
    assert.deepEqual(icon.applied, ['一个清晰的请求'])
    assert.equal(icon.setDraftCalls.length, 1)
    icon.unmountIcon()
  })

  it('flags the draft as carrying attachments when one is present', async () => {
    const bodies = []
    const icon = await mountIcon({
      draft: '帮我看看这个报错',
      attachments: ['att-1'],
      fetchImpl: (url, options) => {
        if (String(url).endsWith(POLISH_ROUTE)) {
          bodies.push(JSON.parse(options.body))
          return Promise.resolve(jsonResponse({ ok: true, text: '帮我看看这个报错。' }))
        }
        return Promise.resolve(jsonResponse({ ok: true }))
      },
    })
    await icon.clickPolish()
    await icon.flush()
    assert.equal(bodies[0].attachments, true, 'the host cannot see attachments; the client must say so')
    icon.unmountIcon()
  })

  it('refuses a draft past the cap without a request', async () => {
    const icon = await mountIcon({ draft: 'x'.repeat(8001) })
    const before = icon.requests.length
    await icon.clickPolish()
    await icon.flush()
    assert.equal(
      icon.requests.length,
      before,
      'the button checks the cap itself instead of earning a 400',
    )
    assert.deepEqual(icon.notices, [
      { level: 'error', text: `内容太长，暂不支持润色（超过 8000 字符）。` },
    ])
    icon.unmountIcon()
  })

  it('cancels the in-flight polish on a second click', async () => {
    let sent = 0
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url, options) => {
        if (String(url).endsWith(POLISH_ROUTE)) {
          sent += 1
          return new Promise((resolve, reject) => {
            options.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          })
        }
        return Promise.resolve(jsonResponse({ ok: true }))
      },
    })
    await icon.clickPolish()
    assert.equal(icon.polishButton.getAttribute('aria-busy'), 'true')
    await icon.clickPolish()
    await icon.flush()
    assert.equal(sent, 1, 'the second click cancels, it does not fire a second request')
    assert.equal(icon.polishButton.getAttribute('aria-busy'), 'false')
    assert.deepEqual(icon.notices, [{ level: 'info', text: '已取消润色。' }])
    icon.unmountIcon()
  })

  it('restores the pre-polish draft through the undo arrow', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(POLISH_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, text: '请帮我看看。' }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    await icon.clickPolish()
    await icon.flush()
    assert.equal(icon.draftNow, '请帮我看看。')
    await icon.clickUndo()
    await icon.flush()
    assert.equal(icon.draftNow, '帮我看看')
    assert.equal(icon.undoButton ?? null, null)
    assert.deepEqual(icon.notices.at(-1), { level: 'info', text: '已撤销，输入框回到润色前的内容。' })
    icon.unmountIcon()
  })

  it('drops the undo offer at the next edit', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(POLISH_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, text: '请帮我看看。' }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    await icon.clickPolish()
    await icon.flush()
    assert.ok(icon.undoButton)
    icon.setDraft('我自己改了一句')
    await icon.flush()
    assert.equal(icon.undoButton ?? null, null, 'the undo offer dies when the draft moves on')
    icon.unmountIcon()
  })

  it('drops a result and aborts the in-flight request when the user edits or clears the draft', async () => {
    let aborted = false
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url, options) => {
        if (String(url).endsWith(POLISH_ROUTE)) {
          return new Promise((_, reject) => {
            options.signal?.addEventListener('abort', () => {
              aborted = true
              reject(new Error('aborted'))
            })
          })
        }
        return Promise.resolve(jsonResponse({ ok: true }))
      },
    })
    const click = icon.clickPolish()
    icon.setDraft('我先改一句')
    await click
    await icon.flush()
    assert.equal(aborted, true, 'editing the draft aborts the in-flight fetch immediately')
    assert.equal(icon.draftNow, '我先改一句', 'the newer text wins')
    assert.deepEqual(icon.notices, [{ level: 'info', text: '润色期间内容被修改，已放弃本次结果。' }])

    aborted = false
    const click2 = icon.clickPolish()
    icon.setDraft('')
    await click2
    await icon.flush()
    assert.equal(aborted, true, 'clearing the draft also aborts the in-flight fetch')
    icon.unmountIcon()
  })

  it('maps a rejected request to the sentence that names the way out', async () => {
    for (const [code, expected] of [
      ['model-output', '模型这次没有给出可用的正文。再试一次，或换个模型。'],
      ['unavailable', '模型服务暂时不可用。稍后再试。'],
      ['timeout', '模型想太久超时了。稍后再试。'],
      ['bad-request', '这次润色请求被拒绝了。再试一次。'],
      ['model-unavailable', '润色模型不可用，请在插件详情页重新选择。'],
    ]) {
      const icon = await mountIcon({
        draft: '帮我看看',
        fetchImpl: (url) =>
          String(url).endsWith(POLISH_ROUTE)
            ? Promise.resolve(jsonResponse({ ok: false, code, message: 'internal detail' }, 502))
            : Promise.resolve(jsonResponse({ ok: true })),
      })
      await icon.clickPolish()
      await icon.flush()
      assert.deepEqual(icon.notices, [{ level: 'error', text: expected }])
      icon.unmountIcon()
    }
  })

  it('keeps the draft untouched when the model returns nothing usable', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(POLISH_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, text: '' }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    await icon.clickPolish()
    await icon.flush()
    assert.equal(icon.draftNow, '帮我看看')
    assert.equal(icon.undoButton ?? null, null)
    assert.deepEqual(icon.notices, [
      { level: 'error', text: '模型这次没有给出可用的正文。再试一次，或换个模型。' },
    ])
    icon.unmountIcon()
  })

  it('spins the arc while the polish is in flight and stops when it lands', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(POLISH_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, text: '请帮我看看。' }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    assert.ok(icon.polishButton.querySelector('svg'), 'the wand renders when idle')
    await icon.clickPolish()
    await icon.flush()
    assert.equal(icon.polishButton.getAttribute('aria-busy'), 'false')
    assert.ok(icon.polishButton.querySelector('svg'), 'a glyph is back once the call ended')
    icon.unmountIcon()
  })

  it('does not re-render PolishIcon on idle keystrokes once draft is non-empty, and still sends latest draft on click', async () => {
    let sentBody = null
    const icon = await mountIcon({
      draft: 'a',
      attachments: ['att-1'],
      fetchImpl: async (_url, init) => {
        sentBody = JSON.parse(init.body)
        return jsonResponse({ ok: true, text: 'polished' })
      },
    })
    const baseline = icon.renderCount()
    for (let i = 0; i < 50; i += 1) icon.setDraft(`a${'x'.repeat(i + 1)}`)
    assert.equal(icon.renderCount(), baseline, 'idle edits on a non-empty draft must not re-render')
    await icon.clickPolish()
    await icon.flush()
    assert.equal(sentBody.text, `a${'x'.repeat(50)}`)
    assert.equal(sentBody.attachments, true)
    icon.unmountIcon()
  })

  it('accepts 8000 emoji code points and rejects 8001 without firing fetch', async () => {
    let fetches = 0
    const icon = await mountIcon({
      draft: '😀'.repeat(8000),
      fetchImpl: async () => {
        fetches += 1
        return jsonResponse({ ok: true, text: 'ok' })
      },
    })
    await icon.clickPolish()
    await icon.flush()
    assert.equal(fetches, 1)
    icon.setDraft('😀'.repeat(8001))
    await icon.clickPolish()
    await icon.flush()
    assert.equal(fetches, 1, '8001 code points must be rejected client-side')
    icon.unmountIcon()
  })

  it('sends bypassCache: true after undo button or Ctrl+Z, and retains it if the retry fails', async () => {
    const bodies = []
    let failNext = false
    const icon = await mountIcon({
      draft: '原始草稿',
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(init.body))
        if (failNext) {
          failNext = false
          return jsonResponse({ ok: false, code: 'timeout', message: 'timeout' }, 504)
        }
        return jsonResponse({ ok: true, text: `润色版本 ${bodies.length}` })
      },
    })
    await icon.clickPolish()
    await icon.flush()
    await icon.clickUndo()
    await icon.flush()

    failNext = true
    await icon.clickPolish()
    await icon.flush()
    assert.equal(bodies[0].bypassCache, undefined)
    assert.equal(bodies[1].bypassCache, true)

    await icon.clickPolish()
    await icon.flush()
    assert.equal(bodies[2].bypassCache, true, 'failed bypass retry keeps bypassCache on next attempt')

    icon.setDraft('原始草稿')
    await icon.flush()
    await icon.clickPolish()
    await icon.flush()
    assert.equal(bodies[3].bypassCache, true, 'Ctrl+Z restoring pre-polish draft also bypasses cache')
    icon.unmountIcon()
  })
})

describe('bundle model picker', { skip }, () => {
  it('renders "follow the conversation model" by default', async () => {
    const cfg = await mountConfig({
      catalogImpl: () =>
        Promise.resolve(
          jsonResponse({
            ok: true,
            groups: [{ id: 'prov-a', name: 'Provider A', models: [{ id: 'model-1', name: 'Model One' }] }],
            saved: null,
          }),
        ),
    })
    assert.match(cfg.trigger.textContent, /跟随对话模型（默认）/)
    cfg.unmountConfig()
  })

  it('posts the picked model on save and shows a brief "saved"', async () => {
    const bodies = []
    const cfg = await mountConfig({
      catalogImpl: () =>
        Promise.resolve(
          jsonResponse({
            ok: true,
            groups: [{ id: 'prov-a', name: 'Provider A', models: [{ id: 'model-1', name: 'Model One' }] }],
            saved: null,
          }),
        ),
      configImpl: (url, options) => {
        bodies.push(JSON.parse(options.body))
        return Promise.resolve(jsonResponse({ ok: true, saved: JSON.parse(options.body).polishModel }))
      },
    })
    await cfg.click(cfg.trigger)
    const row = cfg.rowByText('Provider A / Model One')
    assert.ok(row, 'the model row is listed under its provider group')
    await cfg.click(row)
    await cfg.click(cfg.saveButton)
    await cfg.flush()
    assert.deepEqual(bodies, [{ polishModel: { provider: 'prov-a', model: 'model-1' } }])
    assert.equal(cfg.saveButton.textContent, '已保存')
    cfg.unmountConfig()
  })

  it('shows a red line under the control when saving fails and clears it when re-picking', async () => {
    const cfg = await mountConfig({
      catalogImpl: () =>
        Promise.resolve(
          jsonResponse({
            ok: true,
            groups: [{ id: 'prov-a', name: 'Provider A', models: [{ id: 'model-1', name: 'Model One' }] }],
            saved: null,
          }),
        ),
      configImpl: () => Promise.resolve(jsonResponse({ ok: false, code: 'bad-request', message: 'rejected' }, 400)),
    })
    assert.equal(cfg.saveButton.disabled, true, 'save is disabled when selection matches saved')
    await cfg.click(cfg.trigger)
    await cfg.click(cfg.rowByText('Provider A / Model One'))
    assert.equal(cfg.saveButton.disabled, false, 'save enables once selection changes')
    await cfg.click(cfg.saveButton)
    await cfg.flush()
    assert.ok(cfg.errorLine, 'the failure renders a red line under the control')
    assert.equal(cfg.errorLine.getAttribute('role'), 'alert')
    assert.match(cfg.errorLine.textContent, /保存失败/)

    await cfg.click(cfg.trigger)
    await cfg.click(cfg.rowByText('跟随对话模型（默认）'))
    assert.equal(cfg.errorLine ?? null, null, 're-picking clears the previous error line')
    cfg.unmountConfig()
  })

  it('marks a saved model that left the list as no longer available', async () => {
    const cfg = await mountConfig({
      catalogImpl: () =>
        Promise.resolve(
          jsonResponse({
            ok: true,
            groups: [{ id: 'prov-a', name: 'Provider A', models: [{ id: 'model-1', name: 'Model One' }] }],
            saved: { provider: 'prov-gone', model: 'model-gone' },
          }),
        ),
    })
    await cfg.flush()
    assert.match(cfg.trigger.textContent, /已失效/)
    // The dead value is the current choice only — it is not re-offered to pick.
    await cfg.click(cfg.trigger)
    assert.ok(cfg.rows().every((row) => !row.textContent.includes('已失效')), 'the dead model is not in the menu')
    cfg.unmountConfig()
  })

  it('keeps the control usable when the catalog fails, with a reload row that refetches', async () => {
    let catalogCalls = 0
    const cfg = await mountConfig({
      catalogImpl: () => {
        catalogCalls += 1
        return Promise.resolve(jsonResponse({ ok: false, code: 'unavailable' }, 503))
      },
    })
    await cfg.flush()
    assert.match(cfg.trigger.textContent, /跟随对话模型/)
    await cfg.click(cfg.trigger)
    const reload = cfg.rowByText('重新加载列表')
    assert.ok(reload, 'the reload row is offered in place of the list')
    const before = catalogCalls
    await cfg.click(reload)
    await cfg.flush()
    assert.ok(catalogCalls > before, 'clicking reload refetches the catalog')
    cfg.unmountConfig()
  })

  it('shows loading state while fetching catalog and disables save until dirty', async () => {
    let resolveCatalog
    const cfg = await mountConfig({
      catalogImpl: () =>
        new Promise((resolve) => {
          resolveCatalog = resolve
        }),
    })
    assert.match(cfg.trigger.textContent, /加载中…/)
    assert.equal(cfg.trigger.disabled, true)
    assert.equal(cfg.saveButton.disabled, true)

    await deps.act(async () => {
      resolveCatalog(
        jsonResponse({
          ok: true,
          groups: [{ id: 'prov-a', name: 'Provider A', models: [{ id: 'model-1', name: 'Model One' }] }],
          saved: null,
        }),
      )
    })
    await cfg.flush()
    assert.equal(cfg.trigger.disabled, false)
    assert.match(cfg.trigger.textContent, /跟随对话模型（默认）/)
    assert.equal(cfg.saveButton.disabled, true)
    cfg.unmountConfig()
  })

  it('filters models via the search input in the dropdown menu', async () => {
    const cfg = await mountConfig({
      catalogImpl: () =>
        Promise.resolve(
          jsonResponse({
            ok: true,
            groups: [
              { id: 'prov-a', name: 'Provider A', models: [{ id: 'alpha', name: 'Alpha' }] },
              { id: 'prov-b', name: 'Provider B', models: [{ id: 'beta', name: 'Beta' }] },
            ],
            saved: null,
          }),
        ),
    })
    await cfg.click(cfg.trigger)
    assert.ok(cfg.searchInput, 'search input renders when catalog has models')
    const { Simulate } = await import('react-dom/test-utils')
    await deps.act(async () => {
      Simulate.change(cfg.searchInput, { target: { value: 'beta' } })
    })
    assert.equal(cfg.rows().length, 1)
    assert.ok(cfg.rowByText('Provider B / Beta'))

    await deps.act(async () => {
      Simulate.change(cfg.searchInput, { target: { value: 'nonexistent' } })
    })
    assert.equal(cfg.rows().length, 0)
    assert.match(cfg.emptyState.textContent, /没有匹配的模型/)
    cfg.unmountConfig()
  })

  it('keeps locale/*.json scoped to meta only', async () => {
    const zh = JSON.parse(await readFile(join(here, '..', 'locale', 'zh.json'), 'utf8'))
    const en = JSON.parse(await readFile(join(here, '..', 'locale', 'en.json'), 'utf8'))
    assert.deepEqual(Object.keys(zh), ['meta'])
    assert.deepEqual(Object.keys(en), ['meta'])
  })

  it('memoizes model-picker filtering across hover re-renders', async () => {
    let filteredOutReads = 0
    const models = Array.from({ length: 200 }, (_, i) => {
      const id = `model-${i}`
      const name = `Model ${i}`
      if (i < 199) {
        return {
          id,
          get name() {
            filteredOutReads += 1
            return name
          },
        }
      }
      return { id, name }
    })
    const cfg = await mountConfig({
      catalogImpl: () =>
        Promise.resolve(jsonResponse({ ok: true, groups: [{ id: 'prov-a', name: 'Provider A', models }], saved: null })),
    })
    await cfg.click(cfg.trigger)
    const { Simulate } = await import('react-dom/test-utils')
    await deps.act(async () => {
      Simulate.change(cfg.searchInput, { target: { value: 'model-199' } })
    })
    assert.equal(cfg.rows().length, 1)
    const readsAfterSearch = filteredOutReads
    const targetRow = cfg.rowByText('Model 199')
    for (let i = 0; i < 50; i += 1) {
      await deps.act(async () => {
        targetRow.dispatchEvent(new cfg.dom.window.MouseEvent('mouseover', { bubbles: true }))
        targetRow.dispatchEvent(new cfg.dom.window.MouseEvent('mouseout', { bubbles: true }))
      })
    }
    assert.equal(filteredOutReads, readsAfterSearch, 'hovering must not re-filter hidden models')
    cfg.unmountConfig()
  })
})
