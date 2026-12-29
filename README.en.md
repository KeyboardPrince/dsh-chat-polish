<p align="center">
  <img src="icon.svg" alt="dsh-chat-polish" width="80">
</p>

<p align="center">
  <a href="README.md">中文</a> | <strong>English</strong>
</p>

# dsh-chat-polish

A DeepSeek Harness plugin: **a sparkle polish button in the chat composer**. One click rewrites the draft you typed into a clear, complete message and puts it back in place.

No menu and no settings by default — one click routes clear drafts in under a millisecond locally and rewrites them with that single layer's dedicated prompt, while ambiguous drafts self-route in a single prefix-committed model call. There is exactly one optional setting, on the plugin's detail page: **Polish model**. Leave it alone and nothing changes.

## Install

Requires DeepSeek Harness `>=0.2.1-rc.2 <0.5.0-0` (declared in `package.json#engines.dsh`, verified on `0.3.0-rc.3` / `0.4.0-rc.1`) and Node.js 18+. Choose any of the three methods below.

### Option 1: npm package (recommended)

Package name: `dsh-chat-polish`. In DSH's sidebar **Plugins** page, click **Add plugin** and enter `dsh-chat-polish`, or run via CLI (`dsh plugin` forwards arguments to `pnpm` inside the profile directory):

```sh
dsh plugin --profile <your-profile> add dsh-chat-polish
```

Common profile names include `web`, `desktop`, `tui`, and `headless`.

### Option 2: GitHub repository

In DSH's **Plugins** page, click **Add plugin** and enter `github:KeyboardPrince/dsh-chat-polish`, or use the CLI:

```sh
dsh plugin --profile <your-profile> add github:KeyboardPrince/dsh-chat-polish
```

To pin an exact commit, use `github:KeyboardPrince/dsh-chat-polish#<40-char-sha>`.

### Option 3: Local directory (for development / desktop local install)

```sh
git clone https://github.com/KeyboardPrince/dsh-chat-polish.git
dsh plugin --profile <your-profile> add ./dsh-chat-polish
```

On the desktop app, you can also use the Plugin Manager's local install entry (`install_bundle`) pointing at the cloned `dsh-chat-polish` directory (the desktop profile is managed by the Plugin Manager; the CLI will not touch it).

> DSH automatically appends the package name to `dsh.profile.bundles` in that profile. Restart DSH (or hard-refresh the browser with `Cmd/Ctrl+Shift+R`) if HMR is not active.

### Verify installation

Type any text in the chat composer: a sparkle polish icon appears next to the model selector on the right. Click it to polish the draft in place with an undo arrow beside it. On the plugin's detail page, you will see the **Polish model** setting.

## What it does

- **Instant local routing + single-pass fallback.** Most clear drafts are classified locally in under a millisecond with structural rules and sent directly to a single-layer rewrite; genuinely ambiguous or mixed-intent drafts use a single-pass prefix-committed call (emitting `[C]`, `[S]`, or `[E]` on line 1, stripped before returning) so every click needs at most one main model call instead of two serial round trips. The test is what the result must satisfy, not how short the draft is:
  - **Conservative**: prose written for a human, a question, or a read-only inquiry — restructures and fixes typos/grammar only, preserving the original audience, person, and tone, with no added requirements, facts, or assistant-command framing.
  - **Standard**: an ordinary task (including polite work requests, single small edits, feasibility checks, read-only debugging, copywriting, or visual tweaks) — clarifies the task while preserving tentative phrasing ("can we") and may state the expected output form (e.g. code, diff, list) without inventing paths or adding robustness requirements (no edge cases, error handling, troubleshooting steps, or tests).
  - **Expanded**: a development task carrying two or more functional/logic requirements, or one whose result must be run or verified — adds up to 2 concise, task-specific quality or acceptance criteria only where the draft leaves real engineering gaps (never padding with generic boilerplate), and never adds unrequested actions on data or a running system (expiring logs, clearing rows, overwriting files, changing live settings).
- **Expanded paste protection, edge detachment & skeleton caching.** Automatically detects and preserves closed fenced code blocks (`` ``` `` / `~~~`) as well as unfenced unified diffs, multi-language stack traces and compiler diagnostics (JS/Python/TS/Go/Rust/Java), logs, shell transcripts, HTTP messages, ASCII YAML, multi-line SQL, and standalone JSON:
  - Paste-only drafts (containing no user prose) return immediately with zero model calls;
  - Leading/trailing pasted blocks are detached before calling the model and reattached byte-for-byte afterward so the model never has to retype or risk altering them, while interleaved blocks use collision-free placeholders with strict round-trip validation;
  - **Skeleton cache**: caches polished prose keyed by the detached core skeleton, enabling sub-millisecond zero-token hits when the same prompt wraps different logs or stack traces (re-polishing after undo automatically bypasses the cache).
- **KV-prefix-aligned & signal-gated prompts.** Every layer and language shares an identical invariant system-prompt prefix to maximize provider-side prompt-cache hits, while paste rules, missing-info guidance, and full de-AI word lists attach dynamically only when needed.
- **Boundary isolation, perspective guard & fact-anchor checks.** Drafts are wrapped in `<draft>` tags; standalone Chinese/English preambles, closing offers, and stray outer quotes are stripped, while leaked tier tags or chat-style replies are rejected. A code-level perspective guard fixes or strips assistant-voice inversions ("send me the code"), and a zero-cost hard-fact check verifies CLI flags, paths, URLs, regexes, versions, inline code, and unit-bound numbers (running at most one targeted repair if any were dropped).
- **Thinking turned off.** Whether following the conversation model or using a dedicated polish model, polish never inherits the conversation's thinking effort — it requests the model's no-thinking switch (`off` / `none` / `disabled` / `disable` / `false` / `0` / `no`) whenever advertised, and otherwise sends no reasoning-effort field at all (never a lightweight thinking budget like `low` / `minimal`), with stale-while-revalidate caching for model metadata.
- **De-AI writing cleanup (Chinese & English, signal-gated).** Core rules always enforce plain, direct wording; full Chinese (distilled from the MIT-licensed Humanizer-zh skill) and English AI-cliché lists (`delve`, `seamlessly`, `leverage`, etc.) attach automatically when cliché signals or longer human prose are detected, keeping real engineering terms intact.
- **Clarifies missing intent without guessing.** A deterministic completeness gate appends missing-info guidance only when a standalone task truly lacks core intent, scope, or rules that workspace or pasted context cannot supply, locked to USER -> assistant voice; if the model omits the confirmation line, a code-level fallback appends a standard one (never duplicated); skipped for conservative drafts, attachments, explicit multi-clause specs, and self-contained edits or pasted-focus inspections.
- **Generation-time invariants.** Enforces three strict invariants while writing: facts/numbers/paths/conditions/negations survive unchanged, nothing outside the chosen layer is added, and pasted blocks/placeholders stay identical character for character.

## Behaviour & Settings

- The icon appears only while the draft has text and hides when empty.
- One click starts a polish; **a second click cancels** the call in flight.
- The result **replaces the draft in place**; an undo arrow appears beside it and restores the pre-polish text until the next edit.
- Editing or clearing the draft while a polish is in flight immediately aborts the request and surfaces a notice instead of overwriting your text.
- Drafts over 8000 characters are refused upfront with a notice.
- Failures surface as a clear error notice and leave the draft untouched.
- **Polish model** is one global setting on the plugin's detail page (not in the DSH settings form), with in-menu search. It defaults to **Follow the conversation model (default)**, or you can pick a dedicated model and click **Save**. If a saved dedicated model is removed from the profile, polish fails loudly instead of silently falling back; pick another model and save to recover.

## Compatibility

`engines.dsh` in `package.json` (`>=0.2.1-rc.2 <0.5.0-0`) is the only compatibility declaration, and the Harness reads it directly. Once `engines.dsh` is declared, DSH `peerDependencies` are ignored for compatibility, so do not add a second copy of the rule.

This plugin registers **no `systemPrompt` section**, imports no `@deepseek-ai/*` package, and hard-depends on **`connection`** alone — that is what makes it independently installable and removable.

## Development

```bash
npm run test:host                                        # Host half; needs no dependencies
npm install && npm test                                  # Full suite: Host + Client (jsdom + React)
node test/eval-tier.mjs offline --strict                 # Offline deterministic benchmark (52 default drafts)
node test/eval-tier.mjs offline --corpus=blind --strict  # Offline deterministic benchmark (126 blind drafts)
```

The Host suite drives the real `index.js` against a stub cordis context and asserts that it activates on a context with no `systemPrompt`. The Client suite renders the real `client.js` through a stub `window.__ModuleLoader__` with real React.

Coding conventions live in [AGENTS.md](AGENTS.md) and project terms in [GLOSSARY.md](GLOSSARY.md).

## Changelog

### 0.1.5

- Rich-draft partial polishing & quote context: read `[Quote]` / `[Ref]` atoms via `readRichDraft` to polish only the user text span in place while preserving quotes, separators, Undo, and `bypassCache`; pass code-point-truncated read-only quote excerpts via `richContext.quotes` with strict Host validation, `POLISH_MISSING_INFO` suppression, cache isolation, and invariant KV-prefix preservation.
- Write safety & lifecycle (DSH 0.4 compatibility): separate `insertText` refusal from missing legacy API (refusals never fall back to `setDraft`), add start `draftRev` CAS, undo return-value check, keyboard focus restoration, `onMouseDown` focus preservation, `phase` guards, `useAccess('session/prompt')` visibility guard, and rich-block preflight check.
- Truncation & budget guards: `runCall` captures `finishReason` / `usage` and maps `TIMEOUT` to 504; shared `extraBudget` caps Step 2 extra calls to ≤ 1 (`conservative` floor raised to 512 / 3.0x); truncated outputs never land or enter cache; `temperature: 0.2` is sent only when thinking is explicitly turned off.
- Hardening: single-line `[C]`/`[S]`/`[E]` stripping with original-draft guard, SWR `cacheEpoch` isolation, deterministic `<draft_n>` boundary tags, `validateCandidate` pre-gate with inline placeholder repair, numeric anchor boundary matching, `O(N)` JSON state machine, Windows path and ISO date/time anchors, DSH 0.4 catalog event invalidation, 5500ms error notice TTL, and `./icon` package export.

### 0.1.4

- Compatibility: expanded `engines.dsh` to `>=0.2.1-rc.2 <0.5.0-0` (support DSH `0.4.0-rc.1`).
- Stream finish error handling: handle `error` and `aborted` `finish` chunks in `runCall`.

### 0.1.3

- Thinking off: request the model's own no-thinking switch (`off` / `none` / ...) when advertised; otherwise send no reasoning-effort field at all (no more `low` / `minimal` requests).
- Clarify fallback: when the deterministic gate says a confirmation is needed but the model omits it, a code-level fallback appends one standard confirmation sentence (no duplication); fixed the regex that misclassified “加个验证码”.
- Compatibility: confirmed to load on DSH `0.3.0-rc.3` (`engines.dsh` stays `>=0.2.1-rc.2 <0.4.0-0`).

## License

MIT, see [LICENSE](LICENSE).
