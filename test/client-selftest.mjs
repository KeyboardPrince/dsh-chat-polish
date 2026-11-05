/**
 * dsh-chat-polish — Client half behaviour test.
 *
 * Loads the REAL client.js through a stub `window.__ModuleLoader__` and the
 * REAL React, then exercises both surfaces it registers: the Settings page
 * (two preferences and one save) and the composer seat (the magic-wand button
 * and its undo). The risks worth catching here are component-lifetime ones
 * that only appear on a re-render — hook order across an empty draft, the
 * undo offer dying on the next edit, an abort reaching the in-flight request —
 * which is exactly what a pure-module test cannot see.
 *
 * WHAT THE STUB HAS TO HONOUR:
 *
 *   - `load({ id, factory })` runs the factory with a `require` table supplying
 *     React. client.js imports nothing else from the module table.
 *   - The plugin object declares `inject: ['slots', 'locale']` and registers
 *     both surfaces inside `apply`; the stubs record what was registered so the
 *     test can render the recorded components.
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

const STATE_ROUTE = 'api/dsh-chat-polish.state'
const POLISH_ROUTE = 'api/dsh-chat-polish.polish'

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
 * Load client.js into a fresh jsdom, apply it, and render the Settings page.
 *
 * Everything the tests need hangs off the returned object: the rendered
 * container, the requests the stubbed fetch saw, the recorded slot
 * registrations (the composer seat is rendered from one of them), and the
 * notice store the seat's notify writes into.
 */
async function mountPage({ initial = {}, fetchImpl } = {}) {
  const { React, createRoot, act, JSDOM } = deps

  // A fresh DOM per mount: these tests are about lifetime, and a shared
  // document would let a previous test's tree leak into the next.
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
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
  const state = { polishEnabled: true, polishMode: 'auto', ...initial }

  globalThis.fetch = (url, options) => {
    requests.push({ url: String(url), options })
    if (fetchImpl !== undefined) return fetchImpl(url, options)
    if (options?.method === 'POST') {
      Object.assign(state, JSON.parse(options.body))
      return Promise.resolve(jsonResponse({ ok: true, state }))
    }
    return Promise.resolve(
      jsonResponse({ ok: true, state, meta: { maxChars: 8000, modes: ['auto', 'conservative', 'expand'] } }),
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
    1,
    'expected exactly one settings section',
  )
  assert.equal(
    registeredSections.filter((entry) => entry.spec.name === 'conversation.input.right').length,
    1,
    'expected exactly one composer seat',
  )
  const settingsIndex = registeredSections.findIndex((entry) => entry.spec.name === 'settings.section')
  const seatIndex = registeredSections.findIndex((entry) => entry.spec.name === 'conversation.input.right')
  const { Component } = registeredSections[settingsIndex]

  // The seat's notify routes through the conversation service's id-addressed
  // shell face, survives a dead session, and — the regression this pins —
  // never touches a `scope` argument: slots.inject callbacks receive none.
  {
    const seatSpec = registeredSections[seatIndex].spec
    const routed = seatSpec.inject('session-1')
    assert.equal(typeof routed.notify, 'function', 'inject(sessionId) must provide notify')
    routed.notify('error', '润色失败')
    assert.deepEqual(notified, [{ id: 'session-1', level: 'error', text: '润色失败' }])
    seatSpec.inject('session-gone').notify('error', 'lost')
    assert.equal(notified.length, 1, 'a dead session must not throw out of notify')
  }

  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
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

  const render = () =>
    act(() => {
      root.render(React.createElement(Component, { t, close: () => {} }))
    })

  render()
  await flush()

  return {
    dom,
    container,
    requests,
    state,
    registeredSections,
    noticeStores,
    flush,
    t,
    /** Click a button by its visible label. */
    async click(label) {
      const button = [...container.querySelectorAll('button')].find(
        (b) => b.textContent === label,
      )
      assert.ok(button, `no button labelled ${label}`)
      await act(async () => {
        button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
      })
    },
    async pressKey(key) {
      await act(async () => {
        dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }))
      })
    },
    unmount: () => act(() => root.unmount()),
  }
}

/**
 * Mount the composer seat from its own registration, under a fake input store.
 *
 * `modelSelection` is what the real `useProjection('modelSelection')` delivers:
 * the projection VIEW `{ lastUsed, next }`, NOT the unwrapped selection — the
 * component must unwrap `next ?? lastUsed` itself.
 */
async function mountIcon({
  draft = '',
  modelSelection = null,
  refuseInsert = false,
  fetchImpl,
  attachments = [],
  polishEnabled = true,
} = {}) {
  const base = await mountPage({
    initial: { polishEnabled },
    fetchImpl: fetchImpl ?? ((url) => Promise.resolve(
      String(url).includes('.state')
        ? jsonResponse({ ok: true, state: { polishEnabled, polishMode: 'auto' } })
        : jsonResponse({ ok: true }),
    )),
  })
  const entry = base.registeredSections.find((e) => e.spec.name === 'conversation.input.right')
  const Seat = entry.Component

  // A SIBLING container: mountPage already has a React root on its own
  // container, and two roots on one node corrupt both trees.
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
    setDraft: (text) => update(text),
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
    unmountIcon: () => deps.act(() => root.unmount()),
  }
  return icon
}

describe('settings page', { skip }, () => {
  it('loads the two settings from the state route', async () => {
    const page = await mountPage({ initial: { polishEnabled: false, polishMode: 'expand' } })
    const track = page.container.querySelector('[role="switch"]')
    assert.equal(track.getAttribute('aria-checked'), 'false')
    assert.match(page.container.querySelector('#dsh-chat-polish-polish-mode').textContent, /扩写/)
    assert.match(page.container.textContent, /识别内容类型,并选择合适的润色力度|补充通用质量要求/)
    page.unmount()
  })

  it('saves both choices in one POST', async () => {
    const page = await mountPage()
    const track = page.container.querySelector('[role="switch"]')
    await act(async () => track.dispatchEvent(new page.dom.window.MouseEvent('click', { bubbles: true })))
    assert.equal(track.getAttribute('aria-checked'), 'false')

    const trigger = page.container.querySelector('#dsh-chat-polish-polish-mode')
    await act(async () => trigger.dispatchEvent(new page.dom.window.MouseEvent('click', { bubbles: true })))
    const options = [...page.container.querySelectorAll('[role="menuitemradio"]')]
    assert.deepEqual(
      options.map((option) => option.textContent.replace(/[^\u4e00-\u9fa5]/g, '')),
      ['自动', '保守', '扩写'],
    )
    await act(async () => options[2].dispatchEvent(new page.dom.window.MouseEvent('click', { bubbles: true })))

    await page.click('保存润色设置')
    await page.flush()
    const body = JSON.parse(page.requests.find((request) => request.options?.method === 'POST').options.body)
    assert.deepEqual(body, { polishEnabled: false, polishMode: 'expand' })
    assert.match(page.container.textContent, /润色设置已保存。/)
    page.unmount()
  })

  it('offers the host dropdown, down to its own check mark', async () => {
    const page = await mountPage()
    const trigger = page.container.querySelector('#dsh-chat-polish-polish-mode')
    const triggerStyle = styleOf(trigger)
    assert.ok(triggerStyle.includes('height: 36px'), "the host's 36-high selector")
    assert.ok(triggerStyle.includes('border: 0px'), "the host's trigger carries no border")
    assert.ok(triggerStyle.includes('border-radius: var(--dsw-radius-md)'), "the host's medium radius")
    assert.ok(
      triggerStyle.includes('background: var(--dsw-alias-bg-module-platform)'),
      "the host's filled platform surface",
    )

    await act(async () => trigger.dispatchEvent(new page.dom.window.MouseEvent('click', { bubbles: true })))
    const menu = page.container.querySelector('[role="menu"]')
    assert.ok(menu, 'the trigger opens a panel')
    const panelStyle = styleOf(menu)
    assert.ok(panelStyle.includes('position: fixed'), 'the panel is viewport-placed, not clipped by the column')
    assert.ok(panelStyle.includes('background: var(--dsw-menu-surface-fill'))
    assert.ok(panelStyle.includes('border-radius: var(--dsw-radius-lg)'))
    assert.ok(
      panelStyle.includes('--dsw-elevation-stroke-color: var(--dsw-alias-border-l3)'),
      "the panel's hairline takes the host's dark-theme override",
    )
    assert.equal(
      page.container.querySelector('select#dsh-chat-polish-polish-mode'),
      null,
      'the mode is not a native select: the platform draws that popup',
    )
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')]
    assert.equal(items[0].getAttribute('aria-checked'), 'true')
    assert.ok(styleOf(items[0]).includes('min-height: 34px'), "the host menu item's height")

    // Escape closes and hands focus back to the trigger.
    await act(async () => {
      page.dom.window.document.dispatchEvent(new page.dom.window.KeyboardEvent('keydown', { key: 'Escape' }))
    })
    assert.equal(page.container.querySelector('[role="menu"]'), null)
    assert.equal(page.dom.window.document.activeElement, trigger)
    page.unmount()
  })

  it('copies the host switch, including its focus offset and thumb transition', async () => {
    const page = await mountPage()
    const track = page.container.querySelector('[role="switch"]')
    const knob = track.querySelector('span')
    assert.ok(styleOf(track).includes('outline-offset: 2px'), "the switch's focus offset")
    assert.equal(styleOf(track).includes('transition'), false, 'the host track has no transition')
    assert.ok(styleOf(knob).includes('transition: transform .12s ease'), "the host thumb's transition")
    page.unmount()
  })

  it('says so when the saved settings cannot be read', async () => {
    const page = await mountPage({
      fetchImpl: () => Promise.resolve(jsonResponse({ ok: false }, 500)),
    })
    await page.flush()
    assert.match(page.container.textContent, /读取已保存的润色设置失败。/)
    page.unmount()
  })

  it('reports a rejected save without losing the choice on screen', async () => {
    const page = await mountPage({
      fetchImpl: (url, options) =>
        options?.method === 'POST'
          ? Promise.resolve(jsonResponse({ ok: false, code: 'bad-request', message: 'nope' }, 400))
          : Promise.resolve(jsonResponse({ ok: true, state: { polishEnabled: true, polishMode: 'auto' } })),
    })
    const track = page.container.querySelector('[role="switch"]')
    await act(async () => track.dispatchEvent(new page.dom.window.MouseEvent('click', { bubbles: true })))
    await page.click('保存润色设置')
    await page.flush()
    assert.match(page.container.textContent, /保存润色设置失败。 nope/)
    assert.equal(page.container.querySelector('[role="switch"]').getAttribute('aria-checked'), 'false')
    page.unmount()
  })
})

describe('composer seat', { skip }, () => {
  it('renders nothing while the saved setting hides it', async () => {
    const icon = await mountIcon({ draft: '需要润色', polishEnabled: false })
    assert.equal(icon.polishButton ?? null, null)
    icon.unmountIcon()
    icon.unmount()
  })

  it('renders nothing while the draft is empty, and comes back with text', async () => {
    const icon = await mountIcon({ draft: '' })
    assert.equal(icon.polishButton ?? null, null)
    icon.setDraft('帮我看看')
    await icon.flush()
    assert.ok(icon.polishButton, 'the seat must come back once the draft has text')
    icon.setDraft('')
    await icon.flush()
    assert.equal(icon.polishButton ?? null, null, 'an empty draft hides the seat again')
    icon.unmountIcon()
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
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
      icon.unmount()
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
    icon.unmount()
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
    icon.unmount()
  })
})
