/**
 * dsh-chat-polish — Client half.
 *
 * One surface, about one click: the composer's magic-wand seat
 * (`conversation.input.right`), which replaces the draft in place and offers
 * one undo. A right click (or the Menu key / Shift+F10) on the icon opens the
 * layer menu instead. It is registered whenever the draft has text — there is
 * no Settings page and no show/hide switch.
 *
 * Everything rendered here uses theme tokens only, and imports no Harness
 * Client package: this module is loaded by `window.__ModuleLoader__` against
 * the browser module table, so a shipped package import would fail to resolve.
 * React comes from that table and needs no declaration.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-chat-polish',
  factory(require) {
    const React = require('react')
    const { createElement: h, useCallback, useEffect, useLayoutEffect, useRef, useState } = React

    /** Document-relative, so it survives a non-root mount prefix. */
    const STATE_ROUTE = 'api/dsh-chat-polish.state'
    const POLISH_ROUTE = 'api/dsh-chat-polish.polish'

    /**
     * Cap on a draft the polish button will send. Must equal the Host's
     * MAX_POLISH_CHARS (the route's GET reports it as `meta.maxChars`, but the
     * first click may happen before that answer arrives): the button checks
     * first so the user gets the notice without a round trip the route would
     * reject anyway.
     */
    const MAX_POLISH_CHARS = 8000

    /**
     * How long the composer's info notice bar stays up before the polish seat
     * clears it. The bar itself has no timer and no close button — without
     * this, a "已取消润色。" outlives everything that caused it.
     */
    const NOTICE_TTL_MS = 2500

    // Failure codes the polish route can return, mapped to a sentence that
    // names the problem AND the way out. The Host's raw message rides along
    // as detail for whoever is debugging, but it is English internals and
    // must not be the only thing a Chinese-speaking user reads.
    const POLISH_ERROR_TEXT = {
      'model-output': 'polishErrModelOutput',
      unavailable: 'polishErrUnavailable',
      timeout: 'polishErrTimeout',
      'bad-request': 'polishErrBadRequest',
    }

    /** Locale namespace owned by this plugin. */
    const NS = 'dsh-chat-polish'

    const DICTS = {
      en: {
        polish: 'AI polish',
        polishBusy: 'Polishing… (click again to cancel)',
        polishTooLong: 'That draft is too long to polish (over {max} characters).',
        polishChanged: 'The draft changed while polishing, so the result was dropped.',
        polishErrModelOutput: 'The model returned no usable text this time. Try again or switch the model.',
        polishErrUnavailable: 'The model service is unavailable right now. Try again later.',
        polishErrTimeout: 'The model took too long and was stopped. Try again later.',
        polishErrBadRequest: 'The polish request was rejected. Try again.',
        polishCancelled: 'Polish cancelled.',
        polishUndo: 'Undo polish',
        polishUndone: 'Undone. The draft is back to what it was before polishing.',
        polishModeMenu: 'Polish mode',
        polishModeAuto: 'Auto',
        polishModeConservative: 'Conservative',
        polishModeStandard: 'Standard',
        polishModeExpand: 'Expand',
        polishModeSaveFailed: 'Could not save the polish mode. The previous one is still in use.',
      },
      zh: {
        polish: 'AI 润色',
        polishBusy: '润色中…(再点一次取消)',
        polishTooLong: '内容太长,暂不支持润色(超过 {max} 字符)。',
        polishChanged: '润色期间内容被修改,已放弃本次结果。',
        polishErrModelOutput: '模型这次没有给出可用的正文。再试一次,或换个模型。',
        polishErrUnavailable: '模型服务暂时不可用。稍后再试。',
        polishErrTimeout: '模型想太久超时了。稍后再试。',
        polishErrBadRequest: '这次润色请求被拒绝了。再试一次。',
        polishCancelled: '已取消润色。',
        polishUndo: '撤销润色',
        polishUndone: '已撤销,输入框回到润色前的内容。',
        polishModeMenu: '润色档位',
        polishModeAuto: '自动',
        polishModeConservative: '保守',
        polishModeStandard: '标准',
        polishModeExpand: '扩写',
        polishModeSaveFailed: '换档失败,还是原来的档。',
      },
    }

    /**
     * Characters a human would count, i.e. Unicode code points.
     *
     * Must agree with the Host's cap, which counts the same way. `String#length`
     * counts UTF-16 code units, so an emoji counts as two.
     */
    function countCharacters(value) {
      let count = 0
      for (const _ of String(value)) count += 1
      return count
    }

    /**
     * How the mode menu's panel is placed: right-aligned to its anchor, its
     * bottom edge 4px ABOVE the anchor, never closer than 12px to a viewport
     * edge, and never taller than 360px before it scrolls.
     *
     * The host's own menus open 4px BELOW their anchor. This one cannot: it
     * hangs off the composer icon in the bottom row, where the space below is
     * the window edge, so a downward panel put most of its rows past the
     * bottom of the window.
     */
    const MENU_MARGIN = 12
    const MENU_GAP = 4
    const MENU_MAX_HEIGHT = 360
    /**
     * How short a panel may get before it stops shrinking. The icon sits low,
     * so the room above it decides the cap; a panel squeezed to one row would
     * be useless, so it never goes below this before it scrolls instead.
     */
    const MENU_MIN_HEIGHT = 96

    /** Shared inline styles, copied from the host's own controls. */
    const S = {
      /**
       * The host's own menu panel: the menu fill over a 40px backdrop blur,
       * the large radius, the 4px padding and the prominent elevation that
       * already carries the panel's hairline.
       *
       * `position: fixed` is load-bearing. The plugin cannot portal (no
       * `react-dom`), and an `absolute` panel would be positioned and clipped
       * by whatever ancestor the composer happens to give the seat; a panel
       * wider than its trigger would lose its left edge — padding and the first
       * characters of every row.
       */
      menuPanel: {
        position: 'fixed',
        zIndex: 1100,
        display: 'flex',
        flexDirection: 'column',
        minWidth: 144,
        maxWidth: 'min(360px, calc(100vw - 32px))',
        maxHeight: `min(${MENU_MAX_HEIGHT}px, calc(100vh - 96px))`,
        overflowY: 'auto',
        // The host's own answer to a scrollbar resizing the box it appears in:
        // every one of its scroll regions reserves the gutter.
        scrollbarGutter: 'stable',
        padding: 4,
        border: 0,
        borderRadius: 'var(--dsw-radius-lg)',
        background: 'var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay))',
        backdropFilter: 'var(--dsw-menu-backdrop-filter, none)',
        boxShadow: 'var(--dsw-elevation-prominent)',
        // The hairline inside `--dsw-elevation-prominent` reads THIS token,
        // and the host raises it to the L3 border inside a dark theme.
        '--dsw-elevation-stroke-color': 'var(--dsw-alias-border-l3)',
      },
      /**
       * Where the panel sits for the one frame before it has been measured:
       * laid out (so it has a size to measure) but invisible.
       */
      menuPanelHidden: {
        visibility: 'hidden',
        left: 0,
        top: 0,
      },
      /**
       * One row of a dropdown panel: a medium radius, 34 minimum height, 6x8
       * padding and 13/20 text. The hover fill is the host's own interactive
       * fill, and the chosen row is marked by the check mark, not by a fill.
       */
      menuItem: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        width: '100%',
        minHeight: 34,
        padding: '6px 8px',
        border: 'none',
        borderRadius: 'var(--dsw-radius-md)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: 13,
        lineHeight: '20px',
        textAlign: 'left',
        cursor: 'pointer',
      },
      menuItemOn: {
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
    }

    /**
     * The polish layers, in the order the menu lists them.
     *
     * Kept in step with the Host's `POLISH_MODES`, which the state route
     * publishes as `meta.modes`. Duplicated for the same reason as
     * MAX_POLISH_CHARS above: the menu must render before the state GET
     * resolves, so it cannot wait to learn the list from the route.
     */
    const POLISH_MODE_IDS = ['auto', 'conservative', 'standard', 'expand']

    /** The short name of each polish layer, as shown in the menu. */
    const POLISH_MODE_LABEL = {
      auto: 'polishModeAuto',
      conservative: 'polishModeConservative',
      standard: 'polishModeStandard',
      expand: 'polishModeExpand',
    }

    /**
     * The host's own primitive menu, as the polish icon opens it.
     *
     * It owns no trigger of its own: the composer's magic-wand chip IS the
     * trigger, and the chip's `contextmenu` / menu-key handling is what opens
     * this panel. That split is the point — the menu used to be welded to a
     * Settings-row dropdown trigger, and the Settings page is gone.
     *
     * It still behaves like the host's own menu: Escape closes and hands focus
     * back to the anchor, the arrows walk the options and wrap, a press
     * outside closes, and opening lands focus on the row that is already
     * chosen.
     *
     * A native `<select>` cannot be made to look like this: the popup layer is
     * drawn by the platform, so its square corners, blue highlight bar and
     * missing check mark are not reachable from CSS at all.
     */
    const ModeMenu = function ModeMenu({ anchorRef, open, ariaLabel, value, options, onSelect, onClose }) {
      const [hovered, setHovered] = useState(null)
      // `{ left, top, maxHeight }` in viewport coordinates: the panel is
      // `fixed`, so its inline offsets ARE viewport offsets.
      const [placement, setPlacement] = useState(null)
      const menuRef = useRef(null)

      /**
       * Place the panel above the icon, then keep it there while the page
       * moves.
       *
       * The panel is right-aligned to the anchor, its bottom edge 4px above the
       * anchor's top, clamped to a 12px margin, and capped so it never grows
       * past the room it has. A plain-JS Client half cannot portal — `react-dom`
       * is not among the builtins it is given — and does not need one:
       * `position: fixed` gives the panel the viewport as its coordinate space.
       * It still measures where the panel already IS and corrects by the
       * delta, because a transformed ancestor would make its containing block
       * something other than the viewport.
       */
      useLayoutEffect(() => {
        if (!open) {
          setPlacement(null)
          return
        }
        const place = () => {
          const trigger = anchorRef.current
          const menu = menuRef.current
          if (!trigger || !menu) return
          const rect = trigger.getBoundingClientRect()
          // The VISIBLE viewport, not `window.innerWidth`: that one includes
          // the vertical scrollbar's strip, which no rectangle can ever reach.
          const viewportWidth = document.documentElement.clientWidth
          const width = menu.offsetWidth
          // The room ABOVE the icon, because the panel opens upward from it.
          const room = Math.max(rect.top - MENU_GAP - MENU_MARGIN, MENU_MIN_HEIGHT)
          const maxHeight = Math.min(MENU_MAX_HEIGHT, room)
          const height = Math.min(menu.scrollHeight, maxHeight)
          const left = Math.min(
            Math.max(rect.right - width, MENU_MARGIN),
            Math.max(viewportWidth - width - MENU_MARGIN, MENU_MARGIN),
          )
          const top = Math.max(rect.top - MENU_GAP - height, MENU_MARGIN)
          // `left`/`top` are VIEWPORT coordinates; the inline pair is relative
          // to the panel's OFFSET PARENT, and that is not always the trigger.
          // So measure where the panel already is and move it by the delta.
          const current = menu.getBoundingClientRect()
          const next = {
            left: (Number.parseFloat(menu.style.left) || 0) + (left - current.left),
            top: (Number.parseFloat(menu.style.top) || 0) + (top - current.top),
            maxHeight,
          }
          setPlacement((current) =>
            current && current.left === next.left && current.top === next.top && current.maxHeight === next.maxHeight
              ? current
              : next,
          )
        }
        place()
        // Re-run every frame for as long as the menu is open; the state setter
        // above is identity-checked, so a frame that changes nothing costs one
        // measurement and no render.
        let frame = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(function follow() {
              place()
              frame = requestAnimationFrame(follow)
            })
          : 0
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        return () => {
          if (frame) cancelAnimationFrame(frame)
          window.removeEventListener('scroll', place, true)
          window.removeEventListener('resize', place)
        }
      }, [open, anchorRef, onClose])

      useEffect(() => {
        if (!open) return
        const items = () => [...(menuRef.current?.querySelectorAll('[role="menuitemradio"]') ?? [])]
        const landing = items().find((item) => item.getAttribute('aria-checked') === 'true') ?? items()[0]
        landing?.focus?.()
        if (typeof landing?.scrollIntoView === 'function') landing.scrollIntoView({ block: 'nearest' })

        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            onClose()
            anchorRef.current?.focus()
            return
          }
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          const list = items()
          if (list.length === 0) return
          event.preventDefault()
          const at = list.indexOf(document.activeElement)
          const step = event.key === 'ArrowDown' ? 1 : -1
          const next = at === -1
            ? (step === 1 ? 0 : list.length - 1)
            : (at + step + list.length) % list.length
          list[next].focus()
        }
        const onPointerDown = (event) => {
          if (menuRef.current?.contains(event.target)) return
          if (anchorRef.current?.contains(event.target)) return
          onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('pointerdown', onPointerDown, true)
        }
      }, [open, anchorRef, onClose])

      const choose = (next) => {
        onSelect(next)
        onClose()
        anchorRef.current?.focus()
      }

      if (!open) return null

      return h(
        'div',
        {
          ref: menuRef,
          role: 'menu',
          'aria-label': ariaLabel,
          style: { ...S.menuPanel, ...(placement ?? S.menuPanelHidden) },
        },
        options.map((option) =>
          h(
            'button',
            {
              key: option.id,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': option.id === value ? 'true' : 'false',
              onClick: () => choose(option.id),
              onMouseEnter: () => setHovered(option.id),
              onMouseLeave: () => setHovered((current) => (current === option.id ? null : current)),
              style: { ...S.menuItem, ...(hovered === option.id ? S.menuItemOn : null) },
            },
            // The host's own item label: it takes the rest of the row and
            // clips, so a long value cannot push the check mark off.
            h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, option.label),
            option.id === value
              ? h(
                  'svg',
                  { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', style: { flex: 'none' } },
                  h('path', {
                    d: 'M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4',
                    stroke: 'currentColor',
                    'strokeWidth': 1,
                  }),
                )
              : null,
          ),
        ),
      )
    }

    /**
     * The remembered polish layer: the read on mount and the write one menu pick
     * makes.
     *
     * Pulled out of the seat so the seat keeps one reason to change — the polish
     * flow (request, undo, notices) — while the layer keeps its own. The state
     * route is the only channel this half has to the stored value.
     *
     * A pick is not fire-and-forget. The check must not move before the write
     * lands, or a failed save would show a layer the Host never stored (spec
     * user stories 6 and 9), so the write is awaited and the check moves only on
     * success; a failure leaves the previous layer checked and says so.
     */
    function usePolishMode({ notify, t }) {
      const [mode, setMode] = useState('auto')
      const notifyRef = useRef(notify)
      const tRef = useRef(t)
      notifyRef.current = notify
      tRef.current = t

      // The stored layer is read once per mount. A failed read leaves 自动 in
      // place, and so does a value this build does not know.
      useEffect(() => {
        let cancelled = false
        fetch(STATE_ROUTE, { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : null))
          .then((body) => {
            if (cancelled || body?.ok !== true) return
            const stored = body.state?.polishMode
            if (POLISH_MODE_IDS.includes(stored)) setMode(stored)
          })
          .catch(() => {})
        return () => {
          cancelled = true
        }
      }, [])

      const chooseMode = useCallback(async (next) => {
        try {
          const response = await fetch(STATE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ polishMode: next }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || body?.ok !== true) throw new Error('the layer write was rejected')
          setMode(next)
        } catch {
          notifyRef.current?.(
            'error',
            tRef.current ? tRef.current('polishModeSaveFailed') : 'could not save the polish mode',
          )
        }
      }, [])

      return { mode, chooseMode }
    }

    /**
     * The composer's AI-polish button. Registered into
     * `conversation.input.right` (the plugin seat just before the model
     * selector), it reads the draft through the standard `useInput` hook and
     * writes the polished text back through the standard `inputActions` prop.
     *
     * The model is whatever the Session's modelSelection projection reports
     * (`next ?? lastUsed`), matching what the composer itself would send, and
     * rides the request body because the Host's fetch route has no Session
     * identity to read it from.
     *
     * UX pinned by the user: no process block, no dialog — only the icon
     * itself spins; the result replaces the draft; the button appears only
     * when the draft has text, with no setting that can hide it.
     */
    const PolishIcon = function PolishIcon({ t, useInput, inputActions, useProjection, notify }) {
      const input = useInput((s) => s)
      const draft = input?.draft ?? ''
      // The modelSelection projection delivers the VIEW `{ lastUsed, next }`
      // (each a `{provider, model, reasoningEffort?}` or null) — the shipped
      // consumer unwraps `next ?? lastUsed` and so must this seat. Sending the
      // raw view would serialize as `"selection":{}` (provider/model are view
      // fields, not selection fields) and the route would reject it as a
      // half-pair: the "polish request was rejected" toast.
      const selection = useProjection('modelSelection', (view) => view?.next ?? view?.lastUsed ?? null)
      const [busy, setBusy] = useState(false)
      const [undo, setUndo] = useState(null)
      // With the Settings page gone this seat is the layer's only control, so
      // the layer's read and write live in `usePolishMode` (a hook, so it sits
      // above the empty-draft early return with every other hook); the menu
      // itself belongs to the seat.
      const { mode, chooseMode } = usePolishMode({ notify, t })
      const [menuOpen, setMenuOpen] = useState(false)
      const polishRef = useRef(null)
      const abortRef = useRef(null)
      const notifyRef = useRef(notify)
      notifyRef.current = notify
      const inputRef = useRef(null)
      const actionsRef = useRef(null)
      inputRef.current = input
      actionsRef.current = inputActions

      // Cleanup: an in-flight polish must not outlive the button (a Session
      // switch unmounts it), and its abort reaches the Host's llm call.
      useEffect(
        () => () => {
          abortRef.current?.abort()
        },
        [],
      )

      // The undo offer dies at the first user action that touches the draft
      // again: manual edits arrive here as a draft change, another polish
      // clears it below, and a send empties the draft.
      useEffect(() => {
        if (undo !== null && draft !== undo.polished) setUndo(null)
      }, [draft, undo])

      // Replace the whole draft through the action face's span insert, which
      // the composer applies with its `paste` history tag — one independent
      // undo step, so one Ctrl+Z restores the pre-polish text exactly. The
      // plain setDraft() instead merges the replacement into the user's last
      // typing step (`history-merge`, built for seeding): one Ctrl+Z then
      // peeled that typing and the polish together. A span the editor cannot
      // map or a stale revision falls back to setDraft.
      const replaceDraft = useCallback((text) => {
        const actions = actionsRef.current
        const capture =
          typeof actions?.captureInsertion === 'function' ? actions.captureInsertion() : null
        const applied =
          capture && typeof actions?.insertText === 'function'
            ? actions.insertText(text, {
                start: 0,
                end: (inputRef.current?.draft ?? '').length,
                draftRev: capture.draftRev,
              })
            : false
        if (applied !== true) actions?.setDraft?.(text)
      }, [])

      const runPolish = useCallback(async () => {
        if (busy) {
          // A second click on a spinning icon cancels the polish.
          abortRef.current?.abort()
          return
        }
        const t0 = t
        const text = inputRef.current?.draft ?? ''
        if (text.trim() === '') return
        if (countCharacters(text) > MAX_POLISH_CHARS) {
          notifyRef.current?.('error', t0 ? t0('polishTooLong', { max: MAX_POLISH_CHARS }) : 'too long')
          return
        }
        const snapshot = text
        const controller = new AbortController()
        abortRef.current = controller
        setBusy(true)
        try {
          const response = await fetch(POLISH_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: snapshot,
              // The Host fetch route sees no Session, so only this half can
              // know the draft carries attachments. One bit is enough: the
              // expand layer drops its "ask me what is unclear" line when an
              // attachment may already answer it.
              ...(Array.isArray(inputRef.current?.attachmentIds) &&
              inputRef.current.attachmentIds.length > 0
                ? { attachments: true }
                : {}),
              ...(selection == null
                ? {}
                : {
                    selection: {
                      provider: selection.provider,
                      model: selection.model,
                      ...(selection.reasoningEffort == null ? {} : { effort: selection.reasoningEffort }),
                    },
                  }),
            }),
            signal: controller.signal,
          }).catch((error) => {
            if (controller.signal.aborted) throw error
            notifyRef.current?.('error', t0 ? t0('polishErrUnavailable') : 'unavailable')
            return null
          })
          if (response === null) return
          const body = await response.json().catch(() => null)
          if (!response.ok || body?.ok !== true) {
            const key = POLISH_ERROR_TEXT[body?.code] ?? 'polishErrUnavailable'
            notifyRef.current?.('error', t0 ? t0(key) : 'polish failed')
            return
          }
          const polished = typeof body.text === 'string' ? body.text : ''
          if (polished === '') {
            notifyRef.current?.('error', t0 ? t0('polishErrModelOutput') : 'no output')
            return
          }
          // Apply only if the draft is still the text the polish started
          // from: anything else means the user typed meanwhile, and their
          // newer text wins over a result they can no longer see the origin
          // of.
          if ((inputRef.current?.draft ?? '') !== snapshot) {
            notifyRef.current?.('info', t0 ? t0('polishChanged') : 'dropped')
            return
          }
          replaceDraft(polished)
          setUndo({ before: snapshot, polished })
        } catch (error) {
          if (controller.signal.aborted) {
            notifyRef.current?.('info', t0 ? t0('polishCancelled') : 'cancelled')
            return
          }
          notifyRef.current?.('error', t0 ? t0('polishErrUnavailable') : 'unavailable')
        } finally {
          setBusy(false)
          if (abortRef.current === controller) abortRef.current = null
        }
      }, [busy, selection, t])

      const undoPolish = useCallback(() => {
        if (undo === null) return
        replaceDraft(undo.before)
        notifyRef.current?.('info', t ? t('polishUndone') : 'undone')
        setUndo(null)
      }, [undo, replaceDraft, t])

      const openMenu = useCallback(() => setMenuOpen(true), [])
      const closeMenu = useCallback(() => setMenuOpen(false), [])

      // Hover rides component state: the chip is inline-styled, and :hover
      // needs a stylesheet the plugin does not have. The hook sits ABOVE the
      // empty-draft early return — a hook after a conditional return changes
      // the hook count the moment the draft empties (send clears it), React
      // throws, and the slot error boundary abdicates the entry for good.
      const [hovered, setHovered] = useState(null)

      // Empty draft: no icon at all, so the seat renders nothing rather than a
      // greyed button.
      if (draft.trim() === '') return null

      // Both chips keep the composer's 28x28 round-seat geometry, but rest
      // quiet: transparent until hovered — the background is a hover
      // affordance, not a permanent chip.
      const chipStyle = (key) => ({
        width: 28,
        height: 28,
        flex: 'none',
        border: 'none',
        borderRadius: 999,
        // The composer seat is a circle in the host's own tool row, so it opts
        // out of the app-wide squircle shape like every other round control.
        cornerShape: 'round',
        padding: 0,
        cursor: 'pointer',
        display: 'grid',
        placeItems: 'center',
        // Per-key compare: the two chips share one hovered state, and a bare
        // null-check lit BOTH when either was hovered.
        background: hovered === key ? 'var(--dsw-specific-selector)' : 'transparent',
        color: hovered === key ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
      })
      const chipHandlers = (key) => ({
        onMouseEnter: () => setHovered(key),
        onMouseLeave: () => setHovered((current) => (current === key ? null : current)),
      })

      const label = busy ? t?.('polishBusy') ?? 'polish' : t?.('polish') ?? 'AI polish'
      return h(
        'div',
        { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
        undo !== null && !busy
          ? h(
              'button',
              {
                type: 'button',
                'aria-label': t?.('polishUndo') ?? 'undo polish',
                title: t?.('polishUndo') ?? 'undo polish',
                onClick: undoPolish,
                style: chipStyle('undo'),
                ...chipHandlers('undo'),
              },
              // Undo arrow: a left-pointing curved arrow on a 16x16 grid.
              h(
                'svg',
                { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
                h('path', {
                  d: 'M7 3.5 3.5 7 7 10.5',
                  fill: 'none',
                  stroke: 'currentColor',
                  'strokeWidth': 1.6,
                  'strokeLinecap': 'round',
                  'strokeLinejoin': 'round',
                }),
                h('path', {
                  d: 'M3.5 7h6a3.5 3.5 0 0 1 0 7H8',
                  fill: 'none',
                  stroke: 'currentColor',
                  'strokeWidth': 1.6,
                  'strokeLinecap': 'round',
                  'strokeLinejoin': 'round',
                }),
              ),
            )
          : null,
        h(
          'button',
          {
            ref: polishRef,
            type: 'button',
            'aria-label': label,
            title: label,
            'aria-busy': busy ? 'true' : 'false',
            // The layer is a value choice, so the icon opens the host-style
            // radio menu on a right click or the menu key. A left click is the
            // polish — EXCEPT with the menu open, where the trigger is its own
            // toggle: a press closes the panel (host menu semantics) instead of
            // both closing it and starting a polish. The host's own
            // context-menu system is not used: its items carry action semantics
            // only and cannot say which layer is the current one.
            'aria-haspopup': 'menu',
            'aria-expanded': menuOpen ? 'true' : 'false',
            onContextMenu: (event) => {
              event.preventDefault()
              openMenu()
            },
            onKeyDown: (event) => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault()
                openMenu()
              }
            },
            onClick: () => {
              if (menuOpen) {
                closeMenu()
                return
              }
              runPolish()
            },
            style: chipStyle('polish'),
            ...chipHandlers('polish'),
          },
          busy
            ? h(
                'svg',
                { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
                // The classic quarter-arc spinner. SMIL turns the arc — no
                // stylesheet injection, and the animation dies with the element
                // when the busy state ends. The animateTransform must be a
                // CHILD of the circle: as a sibling it targets its parent — the
                // outer <svg> — and the pivot (8,8) then resolves in the
                // button's coordinate system instead of the viewBox.
                h(
                  'circle',
                  {
                    cx: 8,
                    cy: 8,
                    r: 6,
                    fill: 'none',
                    stroke: 'currentColor',
                    'strokeWidth': 1.6,
                    'strokeLinecap': 'round',
                    strokeDasharray: '9 29',
                  },
                  h('animateTransform', {
                    attributeName: 'transform',
                    attributeType: 'XML',
                    type: 'rotate',
                    from: '0 8 8',
                    to: '360 8 8',
                    dur: '0.8s',
                    repeatCount: 'indefinite',
                  }),
                ),
              )
            : h(
                'svg',
                { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
                // Magic wand (diagonal, tip at top-right) plus two sparks.
                h('path', {
                  d: 'M9.2 3.1 12.9 6.8 5.7 14 2 10.3z',
                  fill: 'none',
                  stroke: 'currentColor',
                  'strokeWidth': 1.4,
                  'strokeLinejoin': 'round',
                }),
                h('path', {
                  d: 'M10.6 1.2v1.6M12.9 3.5l1.1-1.1M14.8 5.4l-1.6.4',
                  fill: 'none',
                  stroke: 'currentColor',
                  'strokeWidth': 1.4,
                  'strokeLinecap': 'round',
                }),
              ),
        ),
        h(ModeMenu, {
          anchorRef: polishRef,
          open: menuOpen,
          ariaLabel: t?.('polishModeMenu') ?? 'Polish mode',
          value: mode,
          options: POLISH_MODE_IDS.map((id) => ({
            id,
            label: t?.(POLISH_MODE_LABEL[id]) ?? id,
          })),
          onSelect: chooseMode,
          onClose: closeMenu,
        }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // `LocaleNamespaceMap` is empty in this build, so the untyped
        // single-locale form is the correct overload here; registering per
        // locale also keeps every shipped language balanced without this
        // plugin having to know the built-in id list at build time.
        const disposers = Object.keys(DICTS).map((locale) =>
          ctx.locale.register(NS, locale, DICTS[locale]),
        )

        ctx.effect(
          () => [
            ...disposers,
            // The composer polish seat. `conversation.input.right` is the
            // list slot immediately before the model selector; its standard
            // session props carry useInput, inputActions, useProjection and
            // the locale thunk. `notify` is not a standard prop: the
            // conversation service is a root singleton, and `input.shell(id)`
            // is its id-addressed shell face. The QueueDock-shaped
            // `sessions.scope(id)` route is unavailable here: dynamic
            // (profile) plugin halves run behind the client guard, which
            // rejects any service call returning a cordis Context, and
            // `slots.inject` callbacks get no scope argument either — the
            // first shipped build lost exactly that way.
            ctx.slots.inject('conversation.input.right', () => {
              // One auto-clear timer per session. A fresh notify resets it, so
              // a stale timer can never fire early; and the timer only clears
              // the store while OUR notice is still the latest one (seq guard)
              // — the composer's own machine posts notices through the same
              // store, and those are not ours to clear.
              const noticeTimers = new Map()
              return ctx.slots.register(
                {
                  name: 'conversation.input.right',
                  id: 'polish',
                  order: 10,
                  locale: NS,
                  inject: (sessionId) => ({
                    notify: (level, text) => {
                      try {
                        const shell = ctx.get('conversation')?.input?.shell?.(sessionId)
                        shell?.notify?.(level, text)
                        // The composer's info notice bar has no timer and no
                        // close button of its own — it lingers until the next
                        // notice. Clear it after a beat. `notices` is a public
                        // field on the shell the service face returns, not a
                        // documented plugin face: the guards degrade to the
                        // lingering-bar status quo if the harness changes it.
                        if (typeof shell?.notices?.set !== 'function') return
                        const mine = shell.notices.getSnapshot?.()?.seq
                        clearTimeout(noticeTimers.get(sessionId))
                        noticeTimers.set(
                          sessionId,
                          setTimeout(() => {
                            noticeTimers.delete(sessionId)
                            try {
                              if (shell.notices.getSnapshot?.()?.seq === mine) shell.notices.set(null)
                            } catch {
                              // The store outlived the bar; clearing is best-effort.
                            }
                          }, NOTICE_TTL_MS),
                        )
                      } catch {
                        // Session gone mid-flight: the notice has nowhere to land.
                      }
                    },
                  }),
                },
                PolishIcon,
              )
            }),
          ],
          'dsh-chat-polish: composer seat',
        )
      },
    }
  },
})
