/**
 * dsh-chat-polish — Client half.
 *
 * One surface, about one click: the composer's sparkle seat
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
  id: 'dsh-chat-polish',
  factory(require) {
    const React = require('react')
    const { createElement: h, useCallback, useEffect, useMemo, useRef, useState } = React

    /** Document-relative, so it survives a non-root mount prefix. */
    const POLISH_ROUTE = 'api/dsh-chat-polish.polish'

    /**
     * The model-catalog read and the config write behind the detail-page
     * picker. Same document-relative spelling as POLISH_ROUTE; the Host half
     * owns both routes and the `polishModel` value they read and write.
     */
    const CATALOG_ROUTE = 'api/dsh-chat-polish.catalog'
    const CONFIG_ROUTE = 'api/dsh-chat-polish.config'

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
      'model-unavailable': 'polishErrModelUnavailable',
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
        polishHasRichBlocks: 'Drafts with reference chips or quote blocks cannot be polished in place yet.',
        polishNoUserText: 'Type what you want to polish alongside the quote or reference.',
        polishNoChanges: 'The draft is already clear — no changes needed.',
        polishApplyFailed: 'Could not apply the polished draft. Your draft was left unchanged.',
        polishUndoFailed: 'Could not undo the polish right now. Your draft was left unchanged.',
        polishErrModelUnavailable: 'The polish model is unavailable. Pick another on the plugin details page.',
        polishModelLabel: 'Polish model',
        polishModelFollow: 'Follow the conversation model (default)',
        polishModelSave: 'Save',
        polishModelSaved: 'Saved',
        polishModelInvalid: 'No longer available — choose again',
        polishModelReload: 'Reload list',
        polishModelErrSave: 'Save failed. Try again.',
        polishModelLoading: 'Loading…',
        polishModelSearch: 'Search models…',
        polishModelNoMatch: 'No matching models',
      },
      zh: {
        polish: 'AI 润色',
        polishBusy: '润色中…（再点一次取消）',
        polishTooLong: '内容太长，暂不支持润色（超过 {max} 字符）。',
        polishChanged: '润色期间内容被修改，已放弃本次结果。',
        polishErrModelOutput: '模型这次没有给出可用的正文。再试一次，或换个模型。',
        polishErrUnavailable: '模型服务暂时不可用。稍后再试。',
        polishErrTimeout: '模型想太久超时了。稍后再试。',
        polishErrBadRequest: '这次润色请求被拒绝了。再试一次。',
        polishCancelled: '已取消润色。',
        polishUndo: '撤销润色',
        polishUndone: '已撤销，输入框回到润色前的内容。',
        polishHasRichBlocks: '含引用卡片或引用块时暂不支持保真润色。',
        polishNoUserText: '请先输入需要润色的内容。',
        polishNoChanges: '原文已足够清晰，未做改动。',
        polishApplyFailed: '无法写入润色结果，草稿保持原样。',
        polishUndoFailed: '暂时无法撤销本次润色，草稿保持原样。',
        polishErrModelUnavailable: '润色模型不可用，请在插件详情页重新选择。',
        polishModelLabel: '润色模型',
        polishModelFollow: '跟随对话模型（默认）',
        polishModelSave: '保存',
        polishModelSaved: '已保存',
        polishModelInvalid: '已失效，请重新选择',
        polishModelReload: '重新加载列表',
        polishModelErrSave: '保存失败，请重试。',
        polishModelLoading: '加载中…',
        polishModelSearch: '搜索模型…',
        polishModelNoMatch: '没有匹配的模型',
      },
    }

    /**
     * True when `value` exceeds `max` Unicode code points.
     *
     * Must agree with the Host's cap, which counts the same way. `String#length`
     * counts UTF-16 code units, so an emoji counts as two.
     */
    function exceedsCharLimit(value, max) {
      const str = String(value)
      if (str.length <= max) return false
      if (str.length > max * 2) return true
      let count = 0
      for (let i = 0; i < str.length; i += 1) {
        const code = str.charCodeAt(i)
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
          const next = str.charCodeAt(i + 1)
          if (next >= 0xdc00 && next <= 0xdfff) i += 1
        }
        count += 1
        if (count > max) return true
      }
      return false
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
    const REFERENCE_PLACEHOLDER_RE = /[\uE100-\uE11D\uFFFC]/gu
    const MAX_RICH_QUOTES = 8
    const MAX_QUOTE_EXCERPT_CHARS = 400
    const MAX_TOTAL_QUOTE_EXCERPT_CHARS = 600

    function cleanQuoteExcerptText(value) {
      return String(value)
        .replace(/\r\n?/g, '\n')
        .replace(/[\uE100-\uE11D\uFFFC]/gu, '')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .trim()
    }

    function sliceQuoteExcerpt(text, limit) {
      const cps = Array.from(text)
      if (cps.length <= limit) return text
      const headCount = Math.floor(limit * 0.65)
      const sep = '\n...\n'
      const tailCount = limit - headCount - sep.length
      if (limit <= 10 || tailCount <= 0) return cps.slice(0, limit).join('')
      return `${cps.slice(0, headCount).join('')}${sep}${cps.slice(cps.length - tailCount).join('')}`
    }

    function collectQuoteExcerpts(candidates) {
      const out = []
      let total = 0
      for (const item of candidates) {
        if (out.length >= MAX_RICH_QUOTES || total >= MAX_TOTAL_QUOTE_EXCERPT_CHARS) break
        const cleaned = cleanQuoteExcerptText(item.text)
        if (cleaned === '') continue
        const remaining = MAX_TOTAL_QUOTE_EXCERPT_CHARS - total
        const sliced = sliceQuoteExcerpt(cleaned, Math.min(MAX_QUOTE_EXCERPT_CHARS, remaining))
        const len = Array.from(sliced).length
        if (len === 0) continue
        out.push({ position: item.position, text: sliced })
        total += len
      }
      return out
    }

    /**
     * Validate a DSH 0.4 rich draft snapshot and resolve the single contiguous
     * user-typed span that can be polished in place without disturbing any
     * QuoteNode / ReferenceChipNode atoms. Returns `{ ok: false, reason }`
     * whenever the draft is unsafe, ambiguous, or carries no user text.
     */
    function resolveEditableTarget(snapshot, curOccurrences, rich) {
      if (rich.hasCommand === true || rich.text !== snapshot || !Array.isArray(rich.atoms)) {
        return { ok: false, reason: 'rich-blocks' }
      }
      for (const atom of rich.atoms) {
        if (
          !atom ||
          (atom.kind !== 'quote' && atom.kind !== 'ref') ||
          !Number.isInteger(atom.offset) ||
          !Number.isInteger(atom.length) ||
          atom.offset < 0 ||
          atom.length <= 0 ||
          atom.offset + atom.length > snapshot.length
        ) {
          return { ok: false, reason: 'rich-blocks' }
        }
      }
      const atoms = [...rich.atoms].sort((a, b) => a.offset - b.offset)
      for (let i = 1; i < atoms.length; i += 1) {
        if (atoms[i].offset < atoms[i - 1].offset + atoms[i - 1].length) {
          return { ok: false, reason: 'rich-blocks' }
        }
      }
      if (atoms.filter((a) => a.kind === 'ref').length !== curOccurrences.length) {
        return { ok: false, reason: 'rich-blocks' }
      }
      if (atoms.length === 0) {
        return {
          ok: true,
          isRich: false,
          editStart: 0,
          editEnd: snapshot.length,
          detectStart: 0,
          detectEnd: snapshot.length,
          editText: snapshot,
          richContext: null,
        }
      }
      const gaps = []
      for (let i = 0; i <= atoms.length; i += 1) {
        const start = i === 0 ? 0 : atoms[i - 1].offset + atoms[i - 1].length
        const end = i === atoms.length ? snapshot.length : atoms[i].offset
        gaps.push({ index: i, start, end })
      }
      const nonEmpty = gaps.filter((g) => snapshot.slice(g.start, g.end).trim() !== '')
      if (nonEmpty.length === 0) return { ok: false, reason: 'no-user-text' }
      if (nonEmpty.length >= 2) return { ok: false, reason: 'rich-blocks' }
      const g = nonEmpty[0]
      const m = g.index
      const leftAtoms = atoms.slice(0, m)
      const rightAtoms = atoms.slice(m)
      const rawSlice = snapshot.slice(g.start, g.end)
      const leadWs = leftAtoms.length > 0 ? (rawSlice.match(/^\s+/)?.[0].length ?? 0) : 0
      const trailWs = rightAtoms.length > 0 ? (rawSlice.match(/\s+$/)?.[0].length ?? 0) : 0
      const editStart = g.start + leadWs
      const editEnd = g.end - trailWs
      if (editStart >= editEnd) return { ok: false, reason: 'no-user-text' }
      const shift = leftAtoms.reduce((sum, a) => sum + (a.length - 1), 0)
      const detectStart = editStart - shift
      const detectEnd = editEnd - shift
      const beforeKinds = [...new Set(leftAtoms.map((a) => a.kind))].sort()
      const afterKinds = [...new Set(rightAtoms.map((a) => a.kind))].sort()
      const quoteExcerpts = collectQuoteExcerpts([
        ...leftAtoms
          .filter((a) => a.kind === 'quote')
          .map((a) => ({ position: 'before', text: typeof a.text === 'string' ? a.text : '' })),
        ...rightAtoms
          .filter((a) => a.kind === 'quote')
          .map((a) => ({ position: 'after', text: typeof a.text === 'string' ? a.text : '' })),
      ])
      const richContext = {
        ...(beforeKinds.length > 0 ? { before: beforeKinds } : {}),
        ...(afterKinds.length > 0 ? { after: afterKinds } : {}),
        ...(quoteExcerpts.length > 0 ? { quotes: quoteExcerpts } : {}),
      }
      return {
        ok: true,
        isRich: true,
        editStart,
        editEnd,
        detectStart,
        detectEnd,
        editText: snapshot.slice(editStart, editEnd),
        richContext,
      }
    }

    const PolishIcon = function PolishIcon({
      t,
      useInput,
      inputActions,
      useProjection,
      useAccess,
      notify,
      hasQuoteBlocks,
      readRichDraft,
    }) {
      const [busy, setBusy] = useState(false)
      const [undo, setUndo] = useState(null)
      // Hover rides component state: the chip is inline-styled, and :hover
      // needs a stylesheet the plugin does not have. All hooks sit ABOVE the
      // empty-draft early return — a hook after a conditional return changes
      // the hook count the moment the draft empties (send clears it), React
      // throws, and the slot error boundary abdicates the entry for good.
      const [hovered, setHovered] = useState(null)
      const inFlightRef = useRef(null)
      const notifyRef = useRef(notify)
      notifyRef.current = notify
      const inputRef = useRef(null)
      const actionsRef = useRef(null)
      const bypassedDraftRef = useRef(null)
      const polishBtnRef = useRef(null)
      const undoBtnRef = useRef(null)
      const pendingFocusRef = useRef(false)
      actionsRef.current = inputActions
      const activeWatch = busy || undo !== null
      const draftSignal = useInput((s) => {
        inputRef.current = s
        const d = s?.draft ?? ''
        return activeWatch ? d : d.trim() !== ''
      })
      // Subscribe to primitive values separately so useSyncExternalStore never
      // loops on freshly allocated selector objects.
      const phase = useInput((s) => s?.phase ?? 'plain')
      const occurrenceCount = useInput((s) => (Array.isArray(s?.occurrences) ? s.occurrences.length : 0))
      const promptDenied = typeof useAccess === 'function' ? useAccess('session/prompt') === false : false
      const hasDraft = typeof draftSignal === 'string' ? draftSignal.trim() !== '' : Boolean(draftSignal)
      const draft = typeof draftSignal === 'string' ? draftSignal : (inputRef.current?.draft ?? '')
      // The modelSelection projection delivers the VIEW `{ lastUsed, next }`
      // (each a `{provider, model, reasoningEffort?}` or null) — the shipped
      // consumer unwraps `next ?? lastUsed` and so must this seat. Sending the
      // raw view would serialize as `"selection":{}` (provider/model are view
      // fields, not selection fields) and the route would reject it as a
      // half-pair: the "polish request was rejected" toast.
      const selection = useProjection('modelSelection', (view) => view?.next ?? view?.lastUsed ?? null)

      // Cleanup: an in-flight polish must not outlive the button (a Session
      // switch unmounts it), and its abort reaches the Host's llm call.
      useEffect(
        () => () => {
          if (inFlightRef.current) {
            inFlightRef.current.reason = 'unmount'
            inFlightRef.current.controller.abort()
          }
        },
        [],
      )

      // Editing (or clearing) the draft while a polish is in flight aborts the
      // request immediately instead of wasting tokens on a result that would be
      // dropped anyway.
      useEffect(() => {
        const current = inFlightRef.current
        if (!busy || current === null || draft === current.snapshot) return
        current.reason = 'changed'
        current.controller.abort()
      }, [draft, busy])

      // Entering a non-plain phase (claimed command chip, adjudicating, or
      // sending) while a polish is in flight aborts the request immediately.
      useEffect(() => {
        const current = inFlightRef.current
        if (!busy || phase === 'plain' || current === null) return
        current.reason = 'changed'
        current.controller.abort()
      }, [busy, phase])

      // The undo offer dies at the first user action that touches the draft
      // again: manual edits arrive here as a draft change, another polish
      // clears it below, and a send empties the draft.
      useEffect(() => {
        if (undo !== null && draft !== undo.polishedDraft) {
          if (draft === undo.beforeDraft) bypassedDraftRef.current = undo.beforeDraft
          setUndo(null)
        }
      }, [draft, undo])

      // Return focus to the polish button only after a keyboard-triggered undo
      // removes the undo button from the DOM.
      useEffect(() => {
        if (undo === null && pendingFocusRef.current) {
          pendingFocusRef.current = false
          polishBtnRef.current?.focus?.()
        }
      }, [undo])

      // Replace a span through the action face's span insert, which the
      // composer applies with its `paste` history tag — one independent undo
      // step, so one Ctrl+Z restores the pre-polish draft (including intact
      // quote/reference chips) exactly. When `captureInsertion`/`insertText`
      // exist (DSH 0.3/0.4), a `false` return is fail-closed and NEVER falls
      // back to `setDraft`. Only legacy hosts missing those APIs may fall back
      // to `setDraft` on plain drafts.
      const applySpan = useCallback((text, span, isRich = false) => {
        const actions = actionsRef.current
        const canInsert =
          typeof actions?.captureInsertion === 'function' && typeof actions?.insertText === 'function'
        if (canInsert) {
          return actions.insertText(text, span) === true
        }
        const curPhase = inputRef.current?.phase ?? 'plain'
        const curOccurrences = Array.isArray(inputRef.current?.occurrences)
          ? inputRef.current.occurrences
          : []
        if (!isRich && curPhase === 'plain' && curOccurrences.length === 0 && typeof actions?.setDraft === 'function') {
          actions.setDraft(text)
          return true
        }
        return false
      }, [])

      const runPolish = useCallback(async () => {
        if (busy) {
          // A second click on a spinning icon cancels the polish.
          if (inFlightRef.current) {
            inFlightRef.current.reason = 'cancelled'
            inFlightRef.current.controller.abort()
          }
          return
        }
        const t0 = t
        const text = inputRef.current?.draft ?? ''
        if (text.trim() === '') return
        const curOccurrences = Array.isArray(inputRef.current?.occurrences)
          ? inputRef.current.occurrences
          : []
        const rich = typeof readRichDraft === 'function' ? readRichDraft() : undefined
        let target
        if (rich === undefined) {
          if (occurrenceCount > 0 || curOccurrences.length > 0 || hasQuoteBlocks?.()) {
            notifyRef.current?.('info', t0 ? t0('polishHasRichBlocks') : 'rich blocks not supported')
            return
          }
          target = {
            ok: true,
            isRich: false,
            editStart: 0,
            editEnd: text.length,
            detectStart: 0,
            detectEnd: text.length,
            editText: text,
            richContext: null,
          }
        } else if (rich === null) {
          notifyRef.current?.('info', t0 ? t0('polishHasRichBlocks') : 'rich blocks not supported')
          return
        } else {
          target = resolveEditableTarget(text, curOccurrences, rich)
          if (!target.ok) {
            const key = target.reason === 'no-user-text' ? 'polishNoUserText' : 'polishHasRichBlocks'
            notifyRef.current?.('info', t0 ? t0(key) : key)
            return
          }
        }
        if (
          target.isRich &&
          (typeof actionsRef.current?.captureInsertion !== 'function' ||
            typeof actionsRef.current?.insertText !== 'function')
        ) {
          notifyRef.current?.('info', t0 ? t0('polishHasRichBlocks') : 'rich blocks not supported')
          return
        }
        if (exceedsCharLimit(target.editText, MAX_POLISH_CHARS)) {
          notifyRef.current?.('error', t0 ? t0('polishTooLong', { max: MAX_POLISH_CHARS }) : 'too long')
          return
        }
        const snapshot = text
        const startRev =
          (typeof actionsRef.current?.captureInsertion === 'function'
            ? actionsRef.current.captureInsertion()?.draftRev
            : undefined) ?? inputRef.current?.draftRev
        const shouldBypass = bypassedDraftRef.current === snapshot
        const controller = new AbortController()
        const inFlight = { snapshot, controller, reason: null }
        inFlightRef.current = inFlight
        setBusy(true)
        try {
          const response = await fetch(POLISH_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: target.editText,
              // The Host fetch route sees no Session, so only this half can
              // know the draft carries attachments. One bit is enough: the
              // expand layer drops its "ask me what is unclear" line when an
              // attachment may already answer it.
              ...(Array.isArray(inputRef.current?.attachmentIds) &&
              inputRef.current.attachmentIds.length > 0
                ? { attachments: true }
                : {}),
              ...(target.richContext ? { richContext: target.richContext } : {}),
              ...(shouldBypass ? { bypassCache: true } : {}),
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
          const cleanPolished = polished.replace(REFERENCE_PLACEHOLDER_RE, '')
          if (cleanPolished.trim() === '') {
            notifyRef.current?.('error', t0 ? t0('polishErrModelOutput') : 'no output')
            return
          }
          // Apply only if the draft is still the text the polish started
          // from and the composer is still in plain editing phase.
          if (
            (inputRef.current?.draft ?? '') !== snapshot ||
            (inputRef.current?.phase ?? 'plain') !== 'plain'
          ) {
            notifyRef.current?.('info', t0 ? t0('polishChanged') : 'dropped')
            return
          }
          const expectedFullAfter =
            snapshot.slice(0, target.editStart) + cleanPolished + snapshot.slice(target.editEnd)
          if (cleanPolished === target.editText) {
            notifyRef.current?.('info', t0 ? t0('polishNoChanges') : 'no changes')
            return
          }
          if (
            !applySpan(
              cleanPolished,
              { start: target.detectStart, end: target.detectEnd, draftRev: startRev },
              target.isRich,
            )
          ) {
            notifyRef.current?.('error', t0 ? t0('polishApplyFailed') : 'apply failed')
            return
          }
          if (shouldBypass) bypassedDraftRef.current = null
          setUndo({
            beforeDraft: snapshot,
            polishedDraft: expectedFullAfter,
            beforeText: target.editText,
            detectStart: target.detectStart,
            afterDetectEnd: target.detectStart + cleanPolished.length,
            isRich: target.isRich,
          })
        } catch (error) {
          if (controller.signal.aborted) {
            const key = inFlight.reason === 'changed' ? 'polishChanged' : 'polishCancelled'
            const fallback = inFlight.reason === 'changed' ? 'dropped' : 'cancelled'
            notifyRef.current?.('info', t0 ? t0(key) : fallback)
            return
          }
          notifyRef.current?.('error', t0 ? t0('polishErrUnavailable') : 'unavailable')
        } finally {
          setBusy(false)
          if (inFlightRef.current === inFlight) inFlightRef.current = null
        }
      }, [applySpan, busy, hasQuoteBlocks, occurrenceCount, readRichDraft, selection, t])

      const undoPolish = useCallback(() => {
        if (undo === null) return
        if (
          (inputRef.current?.draft ?? '') !== undo.polishedDraft ||
          (inputRef.current?.phase ?? 'plain') !== 'plain'
        ) {
          notifyRef.current?.('error', t ? t('polishUndoFailed') : 'undo failed')
          return
        }
        const moveFocus = typeof document !== 'undefined' && document.activeElement === undoBtnRef.current
        const curRev =
          (typeof actionsRef.current?.captureInsertion === 'function'
            ? actionsRef.current.captureInsertion()?.draftRev
            : undefined) ?? inputRef.current?.draftRev
        if (
          !applySpan(
            undo.beforeText,
            { start: undo.detectStart, end: undo.afterDetectEnd, draftRev: curRev },
            undo.isRich,
          )
        ) {
          notifyRef.current?.('error', t ? t('polishUndoFailed') : 'undo failed')
          return
        }
        bypassedDraftRef.current = undo.beforeDraft
        if (moveFocus) pendingFocusRef.current = true
        notifyRef.current?.('info', t ? t('polishUndone') : 'undone')
        setUndo(null)
      }, [undo, applySpan, t])

      // Empty draft (or non-plain/denied composer when idle): render nothing.
      if (!hasDraft || (!busy && (phase !== 'plain' || promptDenied))) return null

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
                ref: undoBtnRef,
                type: 'button',
                'aria-label': t?.('polishUndo') ?? 'undo polish',
                title: t?.('polishUndo') ?? 'undo polish',
                onMouseDown: (e) => e.preventDefault(),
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
            ref: polishBtnRef,
            type: 'button',
            'aria-label': label,
            title: label,
            'aria-busy': busy ? 'true' : 'false',
            onMouseDown: (e) => e.preventDefault(),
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
                  d: 'M7 2 Q8.9 6.9 13.8 8.8 Q8.9 10.7 7 15.6 Q5.1 10.7 0.2 8.8 Q5.1 6.9 7 2 Z',
                  fill: 'currentColor',
                }),
                h('path', {
                  d: 'M13 1.1 Q13.53 2.47 14.9 3 Q13.53 3.53 13 4.9 Q12.47 3.53 11.1 3 Q12.47 2.47 13 1.1 Z',
                  fill: 'currentColor',
                }),
              ),
        ),
      )
    }

    /**
     * Resolve a saved `{provider, model}` reference against the catalog groups.
     * The reference carries the ADAPTER ids (`group.id`, `model.id`) — the pair
     * the Host feeds to `llm.stream` — while display uses the names. Returns
     * the `{ group, model }` pair, or null when that model is no longer listed:
     * the picker then shows the choice as invalid rather than putting it back
     * into the menu.
     */
    function findModelEntry(groups, ref) {
      if (ref == null) return null
      for (const group of groups) {
        if (group?.id !== ref.provider) continue
        for (const model of group.models ?? []) {
          if (model?.id === ref.model) return { group, model }
        }
      }
      return null
    }

    function sameModel(a, b) {
      if (a === null && b === null) return true
      if (a === null || b === null) return false
      return a.provider === b.provider && a.model === b.model
    }

    /**
     * The bundle-detail model picker — a grouped dropdown plus its own Save —
     * rendered on the plugin's page through the keyed `plugins.bundle.config`
     * slot. It reads the model catalog and writes `polishModel` through the
     * Host's own fetch routes; the Client half keeps no state of its own.
     *
     * The dropdown is only a DRAFT: moving it changes nothing until Save POSTs
     * it. Success is just the button's brief "Saved"; failure is one red line
     * under the control — no toast, no navigation, no "currently active" line.
     * A saved model that left the list shows as invalid on the trigger and is
     * NOT offered in the menu; re-picking and saving repairs it. A failed
     * catalog read keeps the control usable: it falls back to "follow the
     * conversation model" plus a reload row that refetches in place.
     *
     * Styled from the host's tokens and the Plugin Manager's own control
     * metrics (docs/dsh-ui-spec.md §5): the trigger and panel copy the host's
     * dropdown (never a native `<select>`), the Save button its primary action.
     */
    const PolishModelConfig = function PolishModelConfig({ t }) {
      const [catalog, setCatalog] = useState({ status: 'loading', groups: [] })
      const [saved, setSaved] = useState(null)
      const [selected, setSelected] = useState(null)
      const [saveState, setSaveState] = useState('idle')
      const [menuOpen, setMenuOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [hover, setHover] = useState(null)
      const wrapperRef = useRef(null)
      const triggerRef = useRef(null)
      const menuRef = useRef(null)
      const searchRef = useRef(null)
      const saveTimerRef = useRef(null)
      const catalogAbortRef = useRef(null)

      const followLabel = t?.('polishModelFollow') ?? 'Follow the conversation model (default)'
      const invalidLabel = t?.('polishModelInvalid') ?? 'No longer available — choose again'
      const reloadLabel = t?.('polishModelReload') ?? 'Reload list'
      const saveLabel = t?.('polishModelSave') ?? 'Save'
      const savedLabel = t?.('polishModelSaved') ?? 'Saved'
      const saveErrorLabel = t?.('polishModelErrSave') ?? 'Save failed. Try again.'
      const loadingLabel = t?.('polishModelLoading') ?? 'Loading…'
      const searchPlaceholder = t?.('polishModelSearch') ?? 'Search models…'
      const noMatchLabel = t?.('polishModelNoMatch') ?? 'No matching models'

      // Read the catalog on mount. A failed read degrades to the reload row
      // instead of blanking the control, so the picker stays usable as "follow".
      const loadCatalog = useCallback(async () => {
        catalogAbortRef.current?.abort()
        const controller = new AbortController()
        catalogAbortRef.current = controller
        setCatalog((current) => ({ ...current, status: 'loading' }))
        try {
          const response = await fetch(CATALOG_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          const body = await response.json().catch(() => null)
          if (controller.signal.aborted) return
          if (!response.ok || body?.ok !== true || !Array.isArray(body.groups)) {
            setCatalog({ status: 'error', groups: [] })
            return
          }
          const initial = body.saved ?? null
          setCatalog({ status: 'ready', groups: body.groups })
          // The draft opens on what is already saved, so the trigger shows the
          // current value; a saved model that vanished is the one case where
          // that value is no longer in the menu.
          setSaved(initial)
          setSelected(initial)
        } catch {
          if (controller.signal.aborted) return
          setCatalog({ status: 'error', groups: [] })
        }
      }, [])

      useEffect(() => {
        loadCatalog()
      }, [loadCatalog])

      // Abort any in-flight catalog read and clear the "Saved" timer on unmount.
      useEffect(
        () => () => {
          catalogAbortRef.current?.abort()
          clearTimeout(saveTimerRef.current)
        },
        [],
      )

      // Clicking outside the picker closes its menu.
      useEffect(() => {
        if (!menuOpen) return
        const onPointerDown = (event) => {
          if (!wrapperRef.current?.contains(event.target)) {
            setMenuOpen(false)
            setQuery('')
          }
        }
        document.addEventListener('mousedown', onPointerDown)
        return () => document.removeEventListener('mousedown', onPointerDown)
      }, [menuOpen])

      // Opening the menu lands focus on the search box (when present) or the
      // current choice (or the first row).
      useEffect(() => {
        if (!menuOpen) return
        if (searchRef.current) {
          searchRef.current.focus()
          return
        }
        const rows = [...(menuRef.current?.querySelectorAll('[data-model-row]') ?? [])]
        const checked = rows.find((row) => row.getAttribute('aria-checked') === 'true')
        ;(checked ?? rows[0])?.focus()
      }, [menuOpen])

      const entry = useMemo(() => findModelEntry(catalog.groups, selected), [catalog.groups, selected])
      const isLoading = catalog.status === 'loading'
      const triggerLabel = isLoading
        ? loadingLabel
        : catalog.status !== 'ready' || selected === null
          ? followLabel
          : entry
            ? `${entry.group.name} / ${entry.model.name}`
            : invalidLabel

      const isDirty = catalog.status === 'ready' ? !sameModel(selected, saved) : false
      const saveDisabled = saveState === 'saving' || isLoading || (catalog.status === 'ready' && !isDirty)

      const closeMenu = useCallback(() => {
        setMenuOpen(false)
        setQuery('')
        triggerRef.current?.focus()
      }, [])

      // Arrows walk the rows (and cycle), Home/End jump; Esc closes and returns
      // focus to the trigger. When focus is inside the search box, only
      // ArrowDown (into the list) and Esc are intercepted.
      const onMenuKeyDown = (event) => {
        if (document.activeElement === searchRef.current) {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            const first = menuRef.current?.querySelector('[data-model-row]')
            first?.focus()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            closeMenu()
          }
          return
        }
        const rows = [...(menuRef.current?.querySelectorAll('[data-model-row]') ?? [])]
        if (rows.length === 0) return
        const index = rows.indexOf(document.activeElement)
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          rows[(index + 1) % rows.length]?.focus()
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          rows[(index - 1 + rows.length) % rows.length]?.focus()
        } else if (event.key === 'Home') {
          event.preventDefault()
          rows[0]?.focus()
        } else if (event.key === 'End') {
          event.preventDefault()
          rows[rows.length - 1]?.focus()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          closeMenu()
        }
      }

      const pick = (value) => {
        setSelected(value)
        setMenuOpen(false)
        setQuery('')
        clearTimeout(saveTimerRef.current)
        setSaveState('idle')
        triggerRef.current?.focus()
      }

      const save = useCallback(async () => {
        setSaveState('saving')
        try {
          const response = await fetch(CONFIG_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ polishModel: selected }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok || body?.ok !== true) {
            setSaveState('error')
            return
          }
          setSaved(body.saved !== undefined ? body.saved : selected)
          setSaveState('saved')
          clearTimeout(saveTimerRef.current)
          saveTimerRef.current = setTimeout(() => setSaveState('idle'), 1500)
        } catch {
          setSaveState('error')
        }
      }, [selected])

      const totalModels = useMemo(
        () => catalog.groups.reduce((sum, g) => sum + (g.models?.length ?? 0), 0),
        [catalog.groups],
      )
      const indexedGroups = useMemo(
        () =>
          catalog.groups.map((group) => ({
            group,
            nameLower: group.name.toLowerCase(),
            idLower: group.id.toLowerCase(),
            models: (group.models ?? []).map((m) => ({
              model: m,
              nameLower: m.name.toLowerCase(),
              idLower: m.id.toLowerCase(),
            })),
          })),
        [catalog.groups],
      )
      const trimmedQuery = query.trim().toLowerCase()
      const showFollow = useMemo(
        () => trimmedQuery === '' || followLabel.toLowerCase().includes(trimmedQuery),
        [followLabel, trimmedQuery],
      )
      const filteredGroups = useMemo(() => {
        if (trimmedQuery === '') return catalog.groups
        return indexedGroups
          .map((item) => {
            const groupMatch =
              item.nameLower.includes(trimmedQuery) || item.idLower.includes(trimmedQuery)
            const models = groupMatch
              ? item.group.models ?? []
              : item.models
                  .filter(
                    (m) => m.nameLower.includes(trimmedQuery) || m.idLower.includes(trimmedQuery),
                  )
                  .map((m) => m.model)
            return models.length > 0 ? { ...item.group, models } : null
          })
          .filter((g) => g !== null)
      }, [catalog.groups, indexedGroups, trimmedQuery])

      // --- host-token styles (docs/dsh-ui-spec.md §5, §9) ---------------------
      const labelStyle = {
        fontSize: 14,
        lineHeight: '22px',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-primary)',
      }
      const triggerStyle = {
        height: 36,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        minWidth: 220,
        padding: '0 14px',
        border: 0,
        borderRadius: 'var(--dsw-radius-md, 12px)',
        background:
          !isLoading && hover === 'trigger'
            ? 'var(--dsw-alias-interactive-bg-hover)'
            : 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 14,
        lineHeight: '22px',
        cursor: isLoading ? 'not-allowed' : 'pointer',
        opacity: isLoading ? 0.4 : 1,
        outlineOffset: 2,
      }
      const saveStyle = {
        height: 36,
        padding: '0 14px',
        border: 0,
        borderRadius: 'var(--dsw-radius-md, 12px)',
        background:
          !saveDisabled && hover === 'save'
            ? 'var(--dsw-alias-button-primary-hover)'
            : 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        fontSize: 14,
        lineHeight: '22px',
        cursor: saveDisabled ? 'not-allowed' : 'pointer',
        opacity: saveDisabled ? 0.4 : 1,
        outlineOffset: 2,
      }
      const menuStyle = {
        position: 'absolute',
        top: 'calc(100% + 4px)',
        left: 0,
        zIndex: 10,
        display: 'flex',
        flexDirection: 'column',
        minWidth: 144,
        maxWidth: 'min(360px, calc(100vw - 32px))',
        maxHeight: 'min(360px, 60vh)',
        overflowY: 'auto',
        scrollbarGutter: 'stable',
        padding: 4,
        border: 0,
        borderRadius: 'var(--dsw-radius-lg, 16px)',
        background: 'var(--dsw-menu-surface-fill)',
        backdropFilter: 'var(--dsw-menu-backdrop-filter)',
        boxShadow: 'var(--dsw-elevation-prominent)',
      }
      const rowStyle = (key) => ({
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        width: '100%',
        minHeight: 34,
        padding: '6px 8px',
        border: 0,
        borderRadius: 'var(--dsw-radius-md, 12px)',
        background: hover === `row:${key}` ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        // Selected rows add no fill (the host's menu keeps `background:
        // transparent`); the check glyph at the row end is the only marker.
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: '20px',
        textAlign: 'left',
        cursor: 'pointer',
        outlineOffset: -2,
      })
      const headerStyle = {
        padding: '6px 8px',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 11,
        lineHeight: '17px',
        fontWeight: 500,
      }
      const searchStyle = {
        width: 'calc(100% - 4px)',
        boxSizing: 'border-box',
        height: 32,
        padding: '0 8px',
        margin: '2px 2px 4px',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-module-platform)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: '20px',
        outline: 'none',
      }
      const emptyStyle = {
        padding: '6px 8px',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: 13,
        lineHeight: '20px',
      }
      const checkGlyph = h(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: 1 },
        h('path', { d: 'M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4' }),
      )

      return h(
        'div',
        { ref: wrapperRef, style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 0' } },
        h('div', { style: labelStyle }, t?.('polishModelLabel') ?? 'Polish model'),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          // Trigger + its menu share one positioned box so the panel anchors
          // under the trigger (the plugin has no portal — see ui-spec §5.5).
          h(
            'div',
            { style: { position: 'relative', display: 'inline-flex' } },
            h(
              'button',
              {
                ref: triggerRef,
                type: 'button',
                'data-model-trigger': '',
                disabled: isLoading,
                'aria-haspopup': 'menu',
                'aria-expanded': menuOpen ? 'true' : 'false',
                onClick: () =>
                  setMenuOpen((open) => {
                    if (open) setQuery('')
                    return !open
                  }),
                onMouseEnter: () => setHover('trigger'),
                onMouseLeave: () => setHover((current) => (current === 'trigger' ? null : current)),
                style: triggerStyle,
              },
              h('span', null, triggerLabel),
              h(
                'svg',
                { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: 1 },
                h('path', { d: 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6' }),
              ),
            ),
            menuOpen
              ? h(
                  'div',
                  { ref: menuRef, role: 'menu', 'data-model-menu': '', onKeyDown: onMenuKeyDown, style: menuStyle },
                  catalog.status === 'ready' && totalModels > 0
                    ? h('input', {
                        ref: searchRef,
                        type: 'text',
                        'data-model-search': '',
                        value: query,
                        placeholder: searchPlaceholder,
                        'aria-label': searchPlaceholder,
                        onChange: (event) => setQuery(event.target.value),
                        style: searchStyle,
                      })
                    : null,
                  // First row: follow the conversation model (value null).
                  showFollow
                    ? h(
                        'button',
                        {
                          type: 'button',
                          role: 'menuitemradio',
                          'aria-checked': selected === null ? 'true' : 'false',
                          'data-model-row': '',
                          onClick: () => pick(null),
                          onMouseEnter: () => setHover('row:follow'),
                          onMouseLeave: () => setHover((current) => (current === 'row:follow' ? null : current)),
                          style: rowStyle('follow'),
                        },
                        h('span', null, followLabel),
                        selected === null ? checkGlyph : null,
                      )
                    : null,
                  catalog.status === 'error'
                    ? h(
                        'button',
                        {
                          type: 'button',
                          role: 'menuitem',
                          'data-model-row': '',
                          onClick: () => {
                            setMenuOpen(false)
                            setQuery('')
                            loadCatalog()
                          },
                          onMouseEnter: () => setHover('row:reload'),
                          onMouseLeave: () => setHover((current) => (current === 'row:reload' ? null : current)),
                          style: rowStyle('reload'),
                        },
                        h('span', null, reloadLabel),
                      )
                    : filteredGroups.length === 0 && !showFollow
                      ? h('div', { 'data-model-empty': '', style: emptyStyle }, noMatchLabel)
                      : filteredGroups.map((group) =>
                          h(
                            'div',
                            { key: group.id, role: 'group', 'aria-label': group.name },
                            h('div', { style: headerStyle }, group.name),
                            (group.models ?? []).map((model) => {
                              const key = `${group.id}/${model.id}`
                              const checked =
                                selected !== null && selected.provider === group.id && selected.model === model.id
                              return h(
                                'button',
                                {
                                  key,
                                  type: 'button',
                                  role: 'menuitemradio',
                                  'aria-checked': checked ? 'true' : 'false',
                                  'data-model-row': '',
                                  onClick: () => pick({ provider: group.id, model: model.id }),
                                  onMouseEnter: () => setHover(`row:${key}`),
                                  onMouseLeave: () => setHover((current) => (current === `row:${key}` ? null : current)),
                                  style: rowStyle(key),
                                },
                                h('span', null, `${group.name} / ${model.name}`),
                                checked ? checkGlyph : null,
                              )
                            }),
                          ),
                        ),
                )
              : null,
          ),
          h(
            'button',
            {
              type: 'button',
              'data-model-save': '',
              disabled: saveDisabled,
              onClick: save,
              onMouseEnter: () => setHover('save'),
              onMouseLeave: () => setHover((current) => (current === 'save' ? null : current)),
              style: saveStyle,
            },
            saveState === 'saved' ? savedLabel : saveLabel,
          ),
        ),
        saveState === 'error'
          ? h(
              'div',
              {
                role: 'alert',
                'data-model-error': '',
                style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 13, lineHeight: '20px' },
              },
              saveErrorLabel,
            )
          : null,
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
              const disposeSlot = ctx.slots.register(
                {
                  name: 'conversation.input.right',
                  id: 'polish',
                  order: 10,
                  locale: NS,
                  inject: (sessionId) => ({
                    hasQuoteBlocks: () => {
                      try {
                        return (ctx.get('conversation')?.input?.shell?.(sessionId)?.draftSnapshot?.quotes?.length ?? 0) > 0
                      } catch {
                        return false
                      }
                    },
                    readRichDraft: () => {
                      try {
                        const shell = ctx.get('conversation')?.input?.shell?.(sessionId)
                        if (!shell || !('draftSnapshot' in shell)) return undefined
                        const snap = shell.draftSnapshot
                        if (!snap || typeof snap.text !== 'string') return null
                        const refs = Array.isArray(snap.references)
                          ? snap.references.map((r) => ({ kind: 'ref', offset: r.offset, length: r.length }))
                          : []
                        const quotes = Array.isArray(snap.quotes)
                          ? snap.quotes.map((q) => ({
                              kind: 'quote',
                              offset: q.offset,
                              length: q.length,
                              text: typeof q.text === 'string' ? q.text : '',
                            }))
                          : []
                        return {
                          text: snap.text,
                          hasCommand: snap.command !== undefined,
                          atoms: [...refs, ...quotes],
                        }
                      } catch {
                        return null
                      }
                    },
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
                          setTimeout(
                            () => {
                              noticeTimers.delete(sessionId)
                              try {
                                if (shell.notices.getSnapshot?.()?.seq === mine) shell.notices.set(null)
                              } catch {
                                // The store outlived the bar; clearing is best-effort.
                              }
                            },
                            level === 'error' ? 5500 : NOTICE_TTL_MS,
                          ),
                        )
                      } catch {
                        // Session gone mid-flight: the notice has nowhere to land.
                      }
                    },
                  }),
                },
                PolishIcon,
              )
              return () => {
                disposeSlot?.()
                for (const timer of noticeTimers.values()) clearTimeout(timer)
                noticeTimers.clear()
              }
            }),
            // The detail-page model picker. `plugins.bundle.config` is a KEYED
            // slot: the owner dispatches `entryKey` = `pkg.name`, so `key` is
            // this bundle's package name and the entry lands on its own page
            // only. The slot passes just `{ view: 'page' }` and no form — the
            // control saves through its own route (PluginManagerPage.tsx:822).
            // `locale: NS` is the generic option that hands the component `t`.
            ctx.slots.inject('plugins.bundle.config', () =>
              ctx.slots.register(
                {
                  name: 'plugins.bundle.config',
                  key: 'dsh-chat-polish',
                  locale: NS,
                },
                PolishModelConfig,
              ),
            ),
          ],
          'dsh-chat-polish: composer seat',
        )
      },
    }
  },
})
