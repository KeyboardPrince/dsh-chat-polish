/**
 * dsh-chat-polish — Client half behaviour test.
 *
 * Loads the REAL client.js through a stub `window.__ModuleLoader__` and the
 * REAL React, then exercises the one surface it registers: the composer seat
 * (the magic-wand button and its undo). The risks worth catching here are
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
const STATE_ROUTE = 'api/dsh-chat-polish.state'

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
  // default 1024x768. The menu placement clamps against the layout viewport,
  // so report the same box here instead of a degenerate one.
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
  const state = { polishMode: 'auto' }

  globalThis.fetch = (url, options) => {
    requests.push({ url: String(url), options })
    if (fetchImpl !== undefined) return fetchImpl(url, options)
    if (options?.method === 'POST') {
      Object.assign(state, JSON.parse(options.body))
      return Promise.resolve(jsonResponse({ ok: true, state }))
    }
    return Promise.resolve(
      jsonResponse({ ok: true, state, meta: { maxChars: 8000, modes: ['auto', 'conservative', 'standard', 'expand'] } }),
    )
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

  return { dom, requests, state, registeredSections, noticeStores, flush, t }
}

/**
 * Mount the composer seat from its own registration, under a fake input store.
 *
 * `modelSelection` is what the real `useProjection('modelSelection')` delivers:
 * the projection VIEW `{ lastUsed, next }`, NOT the unwrapped selection — the
 * component must unwrap `next ?? lastUsed` itself.
 *
 * `placement` overlays a deterministic layout on jsdom (which reports zero
 * rects and zero box sizes), and the harness always makes the panel's measured
 * position reflect its own inline offset — without that, the panel's per-frame
 * placement re-run never reaches a fixed point under jsdom and the suite spins.
 */
async function mountIcon({
  draft = '',
  modelSelection = null,
  refuseInsert = false,
  fetchImpl,
  attachments = [],
  placement = {},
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

  // jsdom has no layout engine, so left unstubbed every rect is zero and the
  // panel's measured position never reflects the inline offset the placement
  // re-run just set — the per-frame correction then never reaches a fixed point.
  // So the panel always reports its own size AND its current viewport position
  // derived from its inline left/top, the way a real offset parent would;
  // `placement` overlays the trigger rect and the measured offset.
  {
    const {
      triggerRect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
      panelOffsetX = 0,
      panelOffsetY = 0,
      panelWidth = 144,
      panelScrollHeight = 200,
    } = placement
    const proto = base.dom.window.HTMLElement.prototype
    proto.getBoundingClientRect = function getBoundingClientRect() {
      if (this.getAttribute?.('role') === 'menu') {
        const left = (Number.parseFloat(this.style.left) || 0) + panelOffsetX
        const top = (Number.parseFloat(this.style.top) || 0) + panelOffsetY
        return {
          x: left,
          y: top,
          left,
          top,
          right: left + panelWidth,
          bottom: top + panelScrollHeight,
          width: panelWidth,
          height: panelScrollHeight,
          toJSON() {},
        }
      }
      if (this.getAttribute?.('aria-haspopup') === 'menu') {
        return { ...triggerRect, x: triggerRect.left, y: triggerRect.top, toJSON() {} }
      }
      return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }
    }
    Object.defineProperty(proto, 'offsetWidth', {
      configurable: true,
      get() {
        return this.getAttribute?.('role') === 'menu' ? panelWidth : 0
      },
    })
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get() {
        return this.getAttribute?.('role') === 'menu' ? panelScrollHeight : 0
      },
    })
  }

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
    selector(deps.React.useSyncExternalStore(subscribe, getSnapshot))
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
  const root = deps.createRoot(iconContainer)
  const render = () =>
    deps.act(() => {
      root.render(deps.React.createElement(Seat, props))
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
        ['AI 润色', '润色中…(再点一次取消)'].includes(b.getAttribute('aria-label')),
      )
    },
    get undoButton() {
      return [...iconContainer.querySelectorAll('button')].find((b) =>
        b.getAttribute('aria-label') === '撤销润色',
      )
    },
    rerender: render,
    clickPolish: () =>
      deps.act(async () => {
        icon.polishButton.dispatchEvent(new base.dom.window.MouseEvent('click', { bubbles: true }))
      }),
    clickUndo: () =>
      deps.act(async () => {
        icon.undoButton.dispatchEvent(new base.dom.window.MouseEvent('click', { bubbles: true }))
      }),
    // The layer menu the polish icon owns. `contextmenu`, the Menu key and
    // Shift+F10 are the three ways in; the panel is the role="menu" box the
    // seat renders once it is open.
    get menuPanel() {
      return iconContainer.querySelector('[role="menu"]')
    },
    get modeRows() {
      return [...iconContainer.querySelectorAll('[role="menuitemradio"]')]
    },
    modeRow: (label) =>
      [...iconContainer.querySelectorAll('[role="menuitemradio"]')].find(
        (row) => row.textContent === label,
      ) ?? null,
    openMenu: () =>
      deps.act(() => {
        icon.polishButton.dispatchEvent(
          new base.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
        )
      }),
    openMenuByKey: (init) =>
      deps.act(() => {
        icon.polishButton.dispatchEvent(
          new base.dom.window.KeyboardEvent('keydown', { bubbles: true, ...init }),
        )
      }),
    pressKey: (target, init) =>
      deps.act(() => {
        target.dispatchEvent(new base.dom.window.KeyboardEvent('keydown', { bubbles: true, ...init }))
      }),
    pressOutside: () =>
      deps.act(() => {
        base.dom.window.document.body.dispatchEvent(
          new base.dom.window.MouseEvent('pointerdown', { bubbles: true }),
        )
      }),
    clickMode: (label) =>
      deps.act(async () => {
        icon.modeRow(label).dispatchEvent(new base.dom.window.MouseEvent('click', { bubbles: true }))
      }),
    unmountIcon: () => deps.act(() => root.unmount()),
  }
  return icon
}

describe('plugin registration', { skip }, () => {
  it('registers only the composer seat, never a settings page', async () => {
    const base = await loadClient()
    assert.deepEqual(
      base.registeredSections.map((entry) => entry.spec.name),
      ['conversation.input.right'],
      "the composer seat is the plugin's only surface",
    )
  })
})

describe('polish layer menu', { skip }, () => {
  it('opens on right click with the four layers and the current one checked', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    assert.equal(icon.menuPanel ?? null, null, 'the menu is closed until asked for')
    await icon.openMenu()
    await icon.flush()
    assert.ok(icon.menuPanel, 'a right click on the polish icon opens the layer menu')
    assert.deepEqual(
      icon.modeRows.map((row) => row.textContent),
      ['自动', '保守', '标准', '扩写'],
    )
    assert.deepEqual(
      icon.modeRows.map((row) => row.getAttribute('aria-checked')),
      ['true', 'false', 'false', 'false'],
      '自动 is the stored default and carries the check',
    )
    icon.unmountIcon()
  })

  // The panel must be a field-for-field copy of the host's own menu: AGENTS
  // treats `position: fixed` and the measured-delta correction as a real-bug
  // guard, so both stay pinned here, not just the surface tokens.
  it("wears the host's menu panel, opens above the trigger, and corrects placement by the measured delta", async () => {
    const triggerRect = { left: 200, top: 700, right: 228, bottom: 728, width: 28, height: 28 }
    const icon = await mountIcon({
      draft: '帮我看看',
      // The panel is measured 5px right and 40px below where its inline
      // left/top put it, as a non-viewport offset parent would.
      placement: { triggerRect, panelOffsetX: 5, panelOffsetY: 40, panelWidth: 144, panelScrollHeight: 200 },
    })
    await icon.openMenu()
    await icon.flush()
    const style = styleOf(icon.menuPanel)
    assert.ok(style.includes('position: fixed'), 'the panel is viewport-placed, not clipped by the composer row')
    assert.ok(style.includes('background: var(--dsw-menu-surface-fill'), "the host's menu fill")
    assert.ok(style.includes('border-radius: var(--dsw-radius-lg)'), "the host's large radius")
    assert.ok(
      style.includes('--dsw-elevation-stroke-color: var(--dsw-alias-border-l3)'),
      "the panel's hairline takes the host's dark-theme override",
    )
    assert.ok(styleOf(icon.modeRows[0]).includes('min-height: 34px'), "the host menu item's height")
    assert.equal(
      icon.menuPanel.style.maxHeight,
      '360px',
      'the cap is the room above the trigger, not the room below it',
    )
    // The panel opens UPWARD from the composer icon: right-aligned to the
    // trigger (228 - 144 = 84), its bottom edge 4px above the trigger's top, so
    // its top is 700 - 4 - 200 = 496. The panel's own inline offset must
    // subtract what it measured, so the corrected viewport position is exactly
    // that target (a naive `left = 84` would land at 89).
    assert.equal(icon.menuPanel.style.left, '79px', 'the inline left subtracts the measured delta')
    assert.equal(icon.menuPanel.style.top, '456px', 'the inline top subtracts the measured delta')
    assert.equal(icon.menuPanel.getBoundingClientRect().left, 84, 'the corrected viewport left is the right-aligned target')
    assert.equal(icon.menuPanel.getBoundingClientRect().top, 496, 'the corrected viewport top sits above the trigger')
    icon.unmountIcon()
  })

  it('opens with the Menu key and with Shift+F10', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    await icon.openMenuByKey({ key: 'ContextMenu' })
    await icon.flush()
    assert.ok(icon.menuPanel, 'the dedicated Menu key opens the layer menu')
    await icon.pressOutside()
    await icon.flush()
    await icon.openMenuByKey({ key: 'F10', shiftKey: true })
    await icon.flush()
    assert.ok(icon.menuPanel, 'Shift+F10 opens the same menu')
    icon.unmountIcon()
  })

  it('checks the layer the state route remembered across reloads', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(STATE_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, state: { polishMode: 'expand' } }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    await icon.openMenu()
    await icon.flush()
    assert.deepEqual(
      icon.modeRows.map((row) => row.getAttribute('aria-checked')),
      ['false', 'false', 'false', 'true'],
      'the stored layer carries the check, not the default',
    )
    icon.unmountIcon()
  })

  it('falls back to 自动 for a stored layer this build does not know', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(STATE_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, state: { polishMode: 'bogus' } }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    await icon.openMenu()
    await icon.flush()
    assert.equal(icon.modeRows[0].getAttribute('aria-checked'), 'true')
    icon.unmountIcon()
  })

  it('writes the picked layer, moves the check and returns focus to the icon', async () => {
    const writes = []
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url, options) => {
        if (String(url).endsWith(STATE_ROUTE) && options?.method === 'POST') {
          const body = JSON.parse(options.body)
          writes.push(body)
          return Promise.resolve(jsonResponse({ ok: true, state: body }))
        }
        return Promise.resolve(jsonResponse({ ok: true }))
      },
    })
    await icon.openMenu()
    await icon.flush()
    await icon.clickMode('标准')
    await icon.flush()
    assert.deepEqual(writes, [{ polishMode: 'standard' }], 'the pick is persisted through the state route')
    assert.equal(icon.menuPanel ?? null, null, 'picking a layer closes the menu')
    assert.equal(
      icon.dom.window.document.activeElement,
      icon.polishButton,
      'focus comes back to the icon',
    )
    await icon.openMenu()
    await icon.flush()
    assert.deepEqual(
      icon.modeRows.map((row) => row.getAttribute('aria-checked')),
      ['false', 'false', 'true', 'false'],
      'the check moved to the picked layer',
    )
    icon.unmountIcon()
  })

  // A fire-and-forget pick could leave the check on a layer the Host never
  // stored (spec user stories 6 and 9), so the write is awaited and a failure
  // keeps the previous check and says so.
  it('keeps the previous check and reports a rejected layer write', async () => {
    const writes = []
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url, options) => {
        if (String(url).endsWith(STATE_ROUTE) && options?.method === 'POST') {
          writes.push(JSON.parse(options.body))
          return Promise.resolve(jsonResponse({ ok: false, code: 'bad-request', message: 'nope' }, 400))
        }
        return Promise.resolve(jsonResponse({ ok: true, state: { polishMode: 'auto' } }))
      },
    })
    await icon.openMenu()
    await icon.flush()
    await icon.clickMode('标准')
    await icon.flush()
    assert.deepEqual(writes, [{ polishMode: 'standard' }], 'the pick still goes through the state route')
    assert.equal(icon.menuPanel ?? null, null, 'the menu closes either way')
    assert.deepEqual(
      icon.notices.at(-1),
      { level: 'error', text: '换档失败,还是原来的档。' },
      'a failed save is visible instead of swallowed',
    )
    await icon.openMenu()
    await icon.flush()
    assert.deepEqual(
      icon.modeRows.map((row) => row.getAttribute('aria-checked')),
      ['true', 'false', 'false', 'false'],
      'the check stays on the layer the Host actually stored',
    )
    icon.unmountIcon()
  })

  it('closes on Escape and hands focus back to the icon', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    await icon.openMenu()
    await icon.flush()
    assert.equal(
      icon.dom.window.document.activeElement,
      icon.modeRows[0],
      'opening lands focus on the row that is already chosen',
    )
    await icon.pressKey(icon.dom.window.document.activeElement, { key: 'Escape' })
    await icon.flush()
    assert.equal(icon.menuPanel ?? null, null)
    assert.equal(icon.dom.window.document.activeElement, icon.polishButton)
    icon.unmountIcon()
  })

  it('closes on a press outside the panel', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    await icon.openMenu()
    await icon.flush()
    assert.ok(icon.menuPanel)
    await icon.pressOutside()
    await icon.flush()
    assert.equal(icon.menuPanel ?? null, null)
    icon.unmountIcon()
  })

  it('walks the layers with the arrow keys and wraps', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    await icon.openMenu()
    await icon.flush()
    await icon.pressKey(icon.dom.window.document.activeElement, { key: 'ArrowDown' })
    assert.equal(icon.dom.window.document.activeElement, icon.modeRows[1])
    await icon.pressKey(icon.dom.window.document.activeElement, { key: 'ArrowUp' })
    assert.equal(icon.dom.window.document.activeElement, icon.modeRows[0])
    await icon.pressKey(icon.dom.window.document.activeElement, { key: 'ArrowUp' })
    assert.equal(
      icon.dom.window.document.activeElement,
      icon.modeRows[3],
      'ArrowUp from the first row wraps to the last',
    )
    icon.unmountIcon()
  })

  // Host menu semantics: a press on an open trigger closes the panel. A left
  // click must not both close the menu and start a polish (spec story 21).
  it('closes the open menu on a left click instead of polishing', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    await icon.openMenu()
    await icon.flush()
    assert.ok(icon.menuPanel)
    await icon.clickPolish()
    await icon.flush()
    assert.equal(icon.menuPanel ?? null, null, 'a trigger press closes the open menu')
    assert.equal(
      icon.requests.filter((r) => r.url.endsWith(POLISH_ROUTE)).length,
      0,
      'closing the menu is not a polish',
    )
    await icon.clickPolish()
    await icon.flush()
    assert.equal(
      icon.requests.filter((r) => r.url.endsWith(POLISH_ROUTE)).length,
      1,
      'with the menu closed the left click polishes again',
    )
    icon.unmountIcon()
  })

  it('keeps the left click the polish and the right click the menu', async () => {
    const icon = await mountIcon({ draft: '帮我看看' })
    await icon.clickPolish()
    await icon.flush()
    assert.equal(icon.menuPanel ?? null, null, 'a left click never opens the menu')
    assert.equal(
      icon.requests.filter((r) => r.url.endsWith(POLISH_ROUTE)).length,
      1,
      'the left click still polishes',
    )
    await icon.openMenu()
    await icon.flush()
    assert.equal(
      icon.requests.filter((r) => r.url.endsWith(POLISH_ROUTE)).length,
      1,
      'opening the menu never polishes',
    )
    icon.unmountIcon()
  })
})

describe('composer seat', { skip }, () => {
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
      { level: 'error', text: `内容太长,暂不支持润色(超过 8000 字符)。` },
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
    assert.deepEqual(icon.notices.at(-1), { level: 'info', text: '已撤销,输入框回到润色前的内容。' })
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

  it('drops a result the user typed over while it was in flight', async () => {
    const icon = await mountIcon({
      draft: '帮我看看',
      fetchImpl: (url) =>
        String(url).endsWith(POLISH_ROUTE)
          ? Promise.resolve(jsonResponse({ ok: true, text: '请帮我看看。' }))
          : Promise.resolve(jsonResponse({ ok: true })),
    })
    const click = icon.clickPolish()
    icon.setDraft('我先改一句')
    await click
    await icon.flush()
    assert.equal(icon.draftNow, '我先改一句', 'the newer text wins')
    assert.deepEqual(icon.notices, [{ level: 'info', text: '润色期间内容被修改,已放弃本次结果。' }])
    icon.unmountIcon()
  })

  it('maps a rejected request to the sentence that names the way out', async () => {
    for (const [code, expected] of [
      ['model-output', '模型这次没有给出可用的正文。再试一次,或换个模型。'],
      ['unavailable', '模型服务暂时不可用。稍后再试。'],
      ['timeout', '模型想太久超时了。稍后再试。'],
      ['bad-request', '这次润色请求被拒绝了。再试一次。'],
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
      { level: 'error', text: '模型这次没有给出可用的正文。再试一次,或换个模型。' },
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
})
