/**
 * dsh-chat-polish — Client half.
 *
 * One surface, about one click: the composer's magic-wand seat
 * (`conversation.input.right`), which replaces the draft in place and offers
 * one undo. It is registered whenever the draft has text — there is no Settings
 * page and no switch that can hide it.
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
    const { createElement: h, useCallback, useEffect, useRef, useState } = React

    /** Document-relative, so it survives a non-root mount prefix. */
    const POLISH_ROUTE = 'api/dsh-chat-polish.polish'

    /**
     * Cap on a draft the polish button will send. Must equal the Host's
     * MAX_POLISH_CHARS: the button checks first so the user gets the notice
     * without a round trip the route would reject anyway.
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
            onClick: () => runPolish(),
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
                // Two sparkles: a big one and a companion in the corner, both
                // solid, the way the wand it replaces had a tip and sparks.
                //
                // The arms curve inward. A straight-edged four-point star reads
                // as a plus at 14px, and the composer already has a plus button
                // two chips to the left; the concave waist is what keeps this
                // reading as a sparkle at the size it is actually drawn at.
                //
                // Hover is the chip's own colour change, not a second drawing:
                // an outline of this shape has no room for its arms at 14px and
                // closes into a ring.
                h('path', {
                  d: 'M6 4.2 Q7.62 8.38 11.8 10 Q7.62 11.62 6 15.8 Q4.38 11.62 0.2 10 Q4.38 8.38 6 4.2 Z',
                  fill: 'currentColor',
                }),
                h('path', {
                  d: 'M13.3 1 Q13.78 2.22 15 2.7 Q13.78 3.18 13.3 4.4 Q12.82 3.18 11.6 2.7 Q12.82 2.22 13.3 1 Z',
                  fill: 'currentColor',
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
