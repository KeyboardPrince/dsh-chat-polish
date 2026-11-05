/**
 * dsh-chat-polish — Client half.
 *
 * Two surfaces, both about one click:
 *
 *  - the composer's magic-wand seat (`conversation.input.right`), which
 *    replaces the draft in place and offers one undo;
 *  - a small Settings page holding the two choices that seat has: whether it is
 *    shown, and which polish layer it applies.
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

    /** Listeners that keep the composer seat in step with a save in Settings. */
    const panelSettingsListeners = new Set()
    const publishPanelSettings = (state) => {
      for (const listener of panelSettingsListeners) listener(state)
    }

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
        nav: 'AI polish',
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
        polishSettingsHint: 'Choose whether the polish tool appears beside the chat input and how strongly it rewrites drafts.',
        polishEnabled: 'Show AI polish in the composer',
        polishEnabledHint: 'When off, the wand is hidden. Your mode choice is kept.',
        polishModeTitle: 'Polish mode',
        polishModeAuto: 'Auto',
        polishModeAutoHint: 'Detect the content type and choose the appropriate strength.',
        polishModeConservative: 'Conservative',
        polishModeConservativeHint: 'Complete references and improve structure and grammar without adding requirements.',
        polishModeExpand: 'Expand',
        polishModeExpandHint: 'May add general quality requirements, but never invents specific facts.',
        savePolish: 'Save polish settings',
        polishSettingsSaved: 'Polish settings saved.',
        unsaved: 'Unsaved changes.',
        loadFailed: 'Could not read the saved polish settings.',
        saveFailed: 'Could not save the polish settings.',
      },
      zh: {
        nav: 'AI 润色',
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
        polishSettingsHint: '设置聊天框是否显示润色工具,以及它改写草稿时采用的力度。',
        polishEnabled: '在聊天框显示 AI 润色',
        polishEnabledHint: '关闭后隐藏魔杖入口,润色模式会继续保留。',
        polishModeTitle: '润色模式',
        polishModeAuto: '自动',
        polishModeAutoHint: '识别内容类型,并选择合适的润色力度。',
        polishModeConservative: '保守',
        polishModeConservativeHint: '只补全指代、整理结构和语法,不增加要求。',
        polishModeExpand: '扩写',
        polishModeExpandHint: '可以补充通用质量要求,但不会虚构具体信息。',
        savePolish: '保存润色设置',
        polishSettingsSaved: '润色设置已保存。',
        unsaved: '有未保存的修改。',
        loadFailed: '读取已保存的润色设置失败。',
        saveFailed: '保存润色设置失败。',
      },
    }

    /** Substitute `{name}` placeholders. Missing values render as empty. */
    function format(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
      )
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
     * How a dropdown panel is placed, copied from the host's own menu
     * positioning: it opens 4px below its anchor, right-aligned to it, never
     * closer than 12px to a viewport edge, and never taller than 360px before
     * it scrolls.
     */
    const MENU_MARGIN = 12
    const MENU_GAP = 4
    const MENU_MAX_HEIGHT = 360
    /**
     * How short a panel may get before it stops shrinking. A trigger sitting at
     * the bottom edge has almost no room under it, and a panel squeezed to one
     * row would be useless; below this the panel keeps this height and the
     * placement clamp lifts it up over the trigger instead.
     */
    const MENU_MIN_HEIGHT = 96

    /** Shared inline styles, copied from the host's own controls. */
    const S = {
      /**
       * A container surface. The host's structural edges are ALWAYS half a
       * pixel; a hairline also needs the stronger border tokens to read at
       * 0.5px, which is why this is L3 and not the faint L1.
       */
      card: {
        border: '0.5px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-sm)',
        background: 'var(--dsw-alias-bg-layer-1)',
        padding: '10px 12px',
      },
      /** The host's `Button`, `outline` variant, at its default size. */
      secondaryButton: {
        boxSizing: 'border-box',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        height: 36,
        padding: '0 14px',
        borderRadius: 'var(--dsw-radius-md)',
        border: '0.5px solid var(--dsw-alias-border-l3)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: 14,
        lineHeight: '22px',
        cursor: 'pointer',
      },
      secondaryButtonOn: {
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      secondary: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },

      /**
       * One host preference row: a hairline rule under the row instead of a
       * box, 16px of vertical padding, the label at 14/22 in the primary
       * colour, its meaning at 12/18 in the tertiary one, and a 48px gutter
       * that keeps the control clear of wrapping text.
       */
      preferenceRow: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '16px 0',
        borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
      },
      preferenceText: {
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        gap: 4,
        minWidth: 0,
        paddingRight: 48,
      },
      preferenceTitle: {
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 14,
        fontWeight: 400,
        lineHeight: '22px',
      },
      preferenceDesc: {
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: 12,
        fontWeight: 400,
        lineHeight: '18px',
      },
      /**
       * The host's own dropdown trigger: 36 high, medium radius, filled with
       * the platform module colour and carrying NO border, 14/22 text, `0 14px`
       * padding and a 12px gap to the chevron.
       */
      preferenceSelector: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 12,
        height: 36,
        padding: '0 14px',
        border: 0,
        borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: 14,
        lineHeight: '22px',
        cursor: 'pointer',
        flex: 'none',
      },
      preferenceSelectorOn: {
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      /**
       * The host's own menu panel: the menu fill over a 40px backdrop blur,
       * the large radius, the 4px padding and the prominent elevation that
       * already carries the panel's hairline.
       *
       * `position: fixed` is load-bearing. An `absolute` panel belongs to the
       * settings column, and that column clips its overflow, so a panel wider
       * than its trigger loses its left edge — padding and the first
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

      /**
       * The primary action: the host's `Button`, `primary` variant, at its
       * default size, in the dedicated pair that clears the contrast floor in
       * both themes.
       */
      primaryButton: {
        boxSizing: 'border-box',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        height: 36,
        padding: '0 14px',
        borderRadius: 'var(--dsw-radius-md)',
        border: 0,
        background: 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        font: 'inherit',
        fontSize: 14,
        lineHeight: '22px',
        fontWeight: 500,
        cursor: 'pointer',
      },
      primaryButtonOn: {
        background: 'var(--dsw-alias-button-primary-hover)',
      },
      /**
       * The host's disabled state for every variant: `opacity: .4` and nothing
       * else.
       */
      buttonOff: {
        opacity: 0.4,
        cursor: 'not-allowed',
      },

      /**
       * The host's own switch: a 36x20 track with 2px padding and no border,
       * filled with the L3 border colour when off and the brand colour when
       * on, and a 16x16 thumb that travels 16px.
       */
      switchTrack: (on) => ({
        boxSizing: 'border-box',
        position: 'relative',
        display: 'block',
        flex: '0 0 auto',
        width: 36,
        height: 20,
        padding: 2,
        border: 0,
        borderRadius: 'var(--dsh-plugin-radius-pill, 999px)',
        // 999px alone is NOT a pill on this host: the app-wide `corner-shape`
        // is `superellipse(1.5)`, and the host's own switch opts out for the
        // same reason.
        cornerShape: 'round',
        background: on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l3)',
        cursor: 'pointer',
        outlineOffset: 2,
      }),
      switchKnob: (on) => ({
        display: 'block',
        width: 16,
        height: 16,
        borderRadius: '50%',
        cornerShape: 'round',
        // The host pairs TWO tokens: the lit thumb is the ink foreground on the
        // light accent track, and only the UNLIT one uses the muted token.
        background: on
          ? 'var(--dsw-alias-label-primary-foreground)'
          : 'var(--dsw-alias-switch-thumb)',
        transform: on ? 'translateX(16px)' : 'none',
        transition: 'transform .12s ease',
      }),
    }

    /** Which explanation belongs to each polish layer. */
    const POLISH_MODE_HINT = {
      auto: 'polishModeAutoHint',
      conservative: 'polishModeConservativeHint',
      expand: 'polishModeExpandHint',
    }

    /** The polish layers, in the order the menu lists them. */
    const POLISH_MODE_IDS = ['auto', 'conservative', 'expand']

    /** The short name of each polish layer, as shown in the trigger. */
    const POLISH_MODE_LABEL = {
      auto: 'polishModeAuto',
      conservative: 'polishModeConservative',
      expand: 'polishModeExpand',
    }

    const toneColor = {
      ok: 'var(--dsw-alias-state-success-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
    }

    /**
     * One host dropdown: the trigger the host's own preference rows use plus
     * the primitive menu they open.
     *
     * It owns its open state: Escape closes and hands focus back to the
     * trigger, the arrows walk the options and wrap, a press outside closes,
     * and opening lands focus on the row that is already chosen.
     *
     * A native `<select>` cannot be made to look like this: the popup layer is
     * drawn by the platform, so its square corners, blue highlight bar and
     * missing check mark are not reachable from CSS at all.
     */
    const Dropdown = function Dropdown({ id, labelledBy, ariaLabel, value, options, onSelect, disabled }) {
      const [open, setOpen] = useState(false)
      const [hovered, setHovered] = useState(null)
      const [triggerHovered, setTriggerHovered] = useState(false)
      // `{ left, top, maxHeight }` in viewport coordinates: the panel is
      // `fixed`, so its inline offsets ARE viewport offsets.
      const [placement, setPlacement] = useState(null)
      const triggerRef = useRef(null)
      const menuRef = useRef(null)
      const valueId = `${id}-value`

      /**
       * Place the panel the way the host places its own menus, then keep it
       * there while the page moves.
       *
       * The host computes a viewport rectangle (right-aligned to the anchor,
       * 4px below it, clamped to a 12px margin, capped so it never grows past
       * the space it has). A plain-JS Client half cannot portal — `react-dom`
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
          const trigger = triggerRef.current
          const menu = menuRef.current
          if (!trigger || !menu) return
          const rect = trigger.getBoundingClientRect()
          // The VISIBLE viewport, not `window.innerWidth`: that one includes
          // the vertical scrollbar's strip, which no rectangle can ever reach.
          const viewportWidth = document.documentElement.clientWidth
          const viewportHeight = document.documentElement.clientHeight
          const width = menu.offsetWidth
          const room = Math.max(viewportHeight - rect.bottom - MENU_GAP - MENU_MARGIN, MENU_MIN_HEIGHT)
          const maxHeight = Math.min(MENU_MAX_HEIGHT, room)
          const height = Math.min(menu.scrollHeight, maxHeight)
          const left = Math.min(
            Math.max(rect.right - width, MENU_MARGIN),
            Math.max(viewportWidth - width - MENU_MARGIN, MENU_MARGIN),
          )
          const top = Math.min(
            Math.max(rect.bottom + MENU_GAP, MENU_MARGIN),
            Math.max(viewportHeight - height - MENU_MARGIN, MENU_MARGIN),
          )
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
      }, [open])

      useEffect(() => {
        if (!open) return
        const items = () => [...(menuRef.current?.querySelectorAll('[role="menuitemradio"]') ?? [])]
        const landing = items().find((item) => item.getAttribute('aria-checked') === 'true') ?? items()[0]
        landing?.focus?.()
        if (typeof landing?.scrollIntoView === 'function') landing.scrollIntoView({ block: 'nearest' })

        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            setOpen(false)
            triggerRef.current?.focus()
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
          if (triggerRef.current?.contains(event.target)) return
          setOpen(false)
        }
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('pointerdown', onPointerDown, true)
        }
      }, [open])

      const choose = (next) => {
        onSelect(next)
        setOpen(false)
        triggerRef.current?.focus()
      }

      const chosen = options.find((option) => option.id === value)
      const nameProps = labelledBy
        ? { 'aria-labelledby': `${labelledBy} ${valueId}` }
        : { 'aria-label': ariaLabel }

      return h(
        'div',
        { style: { position: 'relative', flex: 'none', maxWidth: '100%' } },
        h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            id,
            'aria-haspopup': 'menu',
            'aria-expanded': open ? 'true' : 'false',
            ...nameProps,
            disabled,
            onClick: () => setOpen((was) => !was),
            onMouseEnter: () => setTriggerHovered(true),
            onMouseLeave: () => setTriggerHovered(false),
            style: {
              ...S.preferenceSelector,
              // A trigger whose label can outgrow the panel clips.
              maxWidth: '100%',
              ...(triggerHovered && !disabled ? S.preferenceSelectorOn : null),
            },
          },
          h(
            'span',
            { id: valueId, style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            chosen ? chosen.label : '',
          ),
          // The host's own chevron, down to the curve at the point.
          h(
            'svg',
            { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true', style: { flex: 'none' } },
            h('path', {
              d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
              stroke: 'currentColor',
              'strokeWidth': 1,
            }),
          ),
        ),
        open
          ? h(
              'div',
              {
                ref: menuRef,
                role: 'menu',
                ...(labelledBy ? { 'aria-labelledby': labelledBy } : { 'aria-label': ariaLabel }),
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
          : null,
      )
    }

    /**
     * The Settings page: two choices, one save.
     *
     * The Host-confirmed state and the editable draft are separate, so a save
     * that fails leaves the user's choice on screen and retryable, and a
     * language switch cannot overwrite an unsaved edit (the load effect keeps a
     * `[]` lifetime and reads `t` through a ref).
     */
    function PolishSettingsSection(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => DICTS.en[key] ?? key
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const [hoveredButton, setHoveredButton] = useState(null)
      const [saved, setSaved] = useState({ polishEnabled: true, polishMode: 'auto' })
      const [draft, setDraft] = useState({ polishEnabled: true, polishMode: 'auto' })
      const [notice, setNotice] = useState(null)
      const alive = useRef(true)
      const tRef = useRef(t)
      tRef.current = t

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      useEffect(() => {
        if (notice?.tone !== 'ok') return
        const timer = setTimeout(() => setNotice(null), NOTICE_TTL_MS)
        return () => clearTimeout(timer)
      }, [notice])

      const loadState = useCallback(() => {
        return fetch(STATE_ROUTE, { headers: { accept: 'application/json' } })
          .then(async (response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          })
          .then((body) => {
            if (!body?.ok) return
            const next = {
              polishEnabled: body.state?.polishEnabled !== false,
              polishMode: POLISH_MODE_IDS.includes(body.state?.polishMode) ? body.state.polishMode : 'auto',
            }
            setSaved(next)
            setDraft(next)
          })
      }, [])

      useEffect(() => {
        let cancelled = false
        loadState()
          .catch(() => {
            // Read through the ref: this closure outlives any single `t`.
            if (!cancelled) setNotice({ tone: 'error', text: tRef.current('loadFailed') })
          })
          .finally(() => {
            if (!cancelled) setLoading(false)
          })
        return () => {
          cancelled = true
        }
      }, [loadState])

      const dirty =
        draft.polishEnabled !== saved.polishEnabled || draft.polishMode !== saved.polishMode

      const save = useCallback(() => {
        setBusy(true)
        setNotice(null)
        fetch(STATE_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(draft),
        })
          .then(async (response) => {
            const payload = await response.json().catch(() => null)
            if (!response.ok || !payload?.ok) {
              throw new Error(payload?.message ?? `HTTP ${response.status}`)
            }
            return payload
          })
          .then(() => {
            if (!alive.current) return
            setSaved(draft)
            panelSettingsListeners.forEach((listener) => listener(draft))
            setNotice({ tone: 'ok', text: t('polishSettingsSaved') })
          })
          .catch((error) => {
            if (alive.current) setNotice({ tone: 'error', text: `${t('saveFailed')} ${error.message}` })
          })
          .finally(() => {
            if (alive.current) setBusy(false)
          })
      }, [draft, t])

      const buttonProps = (key, variant, disabled) => {
        const base = variant === 'primary' ? S.primaryButton : S.secondaryButton
        const lit = variant === 'primary' ? S.primaryButtonOn : S.secondaryButtonOn
        return {
          disabled,
          onMouseEnter: () => setHoveredButton(key),
          onMouseLeave: () => setHoveredButton((current) => (current === key ? null : current)),
          style: {
            ...base,
            ...(disabled ? S.buttonOff : hoveredButton === key ? lit : null),
          },
        }
      }

      return h(
        'section',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            maxWidth: 860,
            color: 'var(--dsw-alias-label-primary)',
            // The plugin's own variable layer, defined HERE and never on
            // `:root`, so it cannot leak into the host or another plugin. An
            // undefined token drops the property, it does not fall back.
            '--dsh-plugin-radius-pill': '999px',
          },
        },
        h(
          'header',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('h2', { style: { margin: 0, fontSize: 18, fontWeight: 600 } }, t('nav')),
        ),
        h('p', { style: { ...S.secondary, margin: 0 } }, t('polishSettingsHint')),
        // The enable decision is a boolean, so it uses the host switch rather
        // than a labelled box: same control as every other on/off in Settings.
        h(
          'div',
          { style: S.preferenceRow },
          h(
            'div',
            { style: S.preferenceText },
            h('div', { style: S.preferenceTitle }, t('polishEnabled')),
            h('div', { style: S.preferenceDesc }, t('polishEnabledHint')),
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'switch',
              'aria-checked': draft.polishEnabled ? 'true' : 'false',
              'aria-label': t('polishEnabled'),
              onClick: () =>
                setDraft((current) => ({ ...current, polishEnabled: !current.polishEnabled })),
              style: S.switchTrack(draft.polishEnabled),
            },
            h('span', { style: S.switchKnob(draft.polishEnabled) }),
          ),
        ),
        // The host's own preference row: the label and the meaning of the
        // CURRENT choice on the left, the value and the menu it opens on the
        // right, with a hairline rule under the pair.
        h(
          'div',
          { style: S.preferenceRow },
          h(
            'div',
            { style: S.preferenceText },
            h('div', { id: 'dsh-chat-polish-mode-label', style: S.preferenceTitle }, t('polishModeTitle')),
            h('div', { style: S.preferenceDesc }, t(POLISH_MODE_HINT[draft.polishMode])),
          ),
          h(Dropdown, {
            id: 'dsh-chat-polish-polish-mode',
            labelledBy: 'dsh-chat-polish-mode-label',
            value: draft.polishMode,
            options: POLISH_MODE_IDS.map((mode) => ({ id: mode, label: t(POLISH_MODE_LABEL[mode]) })),
            onSelect: (mode) => setDraft((current) => ({ ...current, polishMode: mode })),
            disabled: loading || busy,
          }),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', paddingTop: 16 } },
          h(
            'span',
            {
              role: 'status',
              'aria-live': 'polite',
              style: { ...S.secondary, color: notice?.tone === 'error' ? toneColor.error : dirty ? toneColor.warn : S.secondary.color },
            },
            notice ? notice.text : dirty ? t('unsaved') : '',
          ),
          h('div', { style: { flex: 1, minWidth: 16 } }),
          h(
            'button',
            {
              type: 'button',
              onClick: save,
              ...buttonProps('save-polish', 'primary', loading || busy || !dirty),
            },
            t('savePolish'),
          ),
        ),
      )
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
     * when the draft has text.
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
      const [polishEnabled, setPolishEnabled] = useState(true)
      const [busy, setBusy] = useState(false)
      const [undo, setUndo] = useState(null)
      const abortRef = useRef(null)
      const notifyRef = useRef(notify)
      notifyRef.current = notify
      const inputRef = useRef(null)
      const actionsRef = useRef(null)
      inputRef.current = input
      actionsRef.current = inputActions

      useEffect(() => {
        const listener = (state) => setPolishEnabled(state.polishEnabled !== false)
        panelSettingsListeners.add(listener)
        return () => panelSettingsListeners.delete(listener)
      }, [])

      useEffect(() => {
        let cancelled = false
        fetch(STATE_ROUTE, { headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((body) => {
            if (!cancelled && body?.ok) setPolishEnabled(body.state?.polishEnabled !== false)
          })
          .catch(() => {})
        return () => {
          cancelled = true
        }
      }, [])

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

      // Hover rides component state: the chip is inline-styled, and :hover
      // needs a stylesheet the plugin does not have. The hook sits ABOVE the
      // empty-draft early return — a hook after a conditional return changes
      // the hook count the moment the draft empties (send clears it), React
      // throws, and the slot error boundary abdicates the entry for good.
      const [hovered, setHovered] = useState(null)

      // Empty draft: no icon at all, so the seat renders nothing rather than a
      // greyed button.
      if (!polishEnabled || draft.trim() === '') return null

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
            type: 'button',
            'aria-label': label,
            title: label,
            'aria-busy': busy ? 'true' : 'false',
            onClick: runPolish,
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
            // A thunk label is re-read on every projection, so the nav row
            // follows a language switch without re-registering this entry.
            ctx.slots.inject('settings.section', () =>
              ctx.slots.register(
                {
                  name: 'settings.section',
                  id: 'chat-polish',
                  // Lands right after the prompt editor's page (25) and before
                  // the market page (40).
                  order: 26,
                  label: () => ctx.locale.bind(NS)('nav'),
                  locale: NS,
                },
                PolishSettingsSection,
              ),
            ),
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
          'dsh-chat-polish: settings section and composer seat',
        )
      },
    }
  },
})
