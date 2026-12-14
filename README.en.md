<p align="center">
  <img src="icon.svg" alt="dsh-chat-polish" width="80">
</p>

<p align="center">
  <a href="README.md">中文</a> | <strong>English</strong>
</p>

# dsh-chat-polish

A DeepSeek Harness plugin: **a sparkle polish button in the chat composer**. One click rewrites the draft you typed into a clear, complete message and puts it back in place.

No menu and no settings by default — one click first classifies the draft with a fast decision tree and then polishes it with that single layer's dedicated prompt. There is exactly one optional setting, on the plugin's detail page: **Polish model**. Leave it alone and nothing changes.

## Install

Requires DeepSeek Harness `>=0.2.1-rc.2 <0.4.0-0` (declared in `package.json#engines.dsh`) and Node.js 18+. Choose any of the three methods below.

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

- **Two-step layer routing with isolated prompts.** One click runs two short calls under a shared timeout: first a sequential decision-tree classification (`temperature: 0`, tiny output), then a single-layer rewrite so rules from other layers never bleed in. The test is what the result must satisfy, not how short the draft is:
  - **Conservative**: prose written for a human, a question, or a read-only inquiry — restructures and fixes typos/grammar only, preserving the original audience, person, and tone, with no added requirements, facts, or assistant-command framing.
  - **Standard**: an ordinary task (including polite work requests, single small edits, copywriting, or visual tweaks) — clarifies the task while preserving tentative phrasing ("can we") and may state the expected output form (e.g. code, diff, list) without inventing paths or adding robustness requirements (no edge cases, error handling, troubleshooting steps, or tests).
  - **Expanded**: a development task carrying two or more functional/logic requirements, or one whose result must be run or verified — adds up to 2 concise, task-specific quality or acceptance criteria only where the draft leaves real engineering gaps (never padding with generic boilerplate), and never adds unrequested actions on data or a running system (expiring logs, clearing rows, overwriting files, changing live settings).
- **Physical code-block protection.** Closed `` ``` `` / `~~~` fenced code blocks are masked with collision-free placeholders before leaving for the model and restored byte-for-byte afterward, saving latency and preventing reformatting or truncation; other paths, logs, stack traces, URLs, and IDs are also preserved verbatim.
- **Boundary isolation & wrapper cleanup.** Drafts are wrapped in `<draft>` tags so the model treats the input strictly as text to rewrite rather than a chat prompt to answer. Standalone Chinese/English preambles and trailing closing offers (e.g. "Let me know if you want me to adjust anything!") are stripped cleanly when absent from the original draft.
- **Thinking turned off when supported.** Whether following the conversation model or using a dedicated polish model, polish never inherits a high thinking effort from the conversation — it requests the model's no-thinking switch (`off` / `none` / `disabled`) whenever advertised, falling back to `minimal` / `low` if offered, and to the model's default otherwise.
- **De-AI writing cleanup (Chinese & English).** Includes both Chinese (distilled from the MIT-licensed Humanizer-zh skill) and English AI-cliché signals (`delve`, `seamlessly`, `leverage`, etc.) while keeping real engineering terms intact.
- **Clarifies missing intent without guessing.** For standalone tasks missing core intent, scope, or rules that cannot be inferred from the workspace, appends one short line asking the assistant to confirm before starting; skipped when the draft carries attachments or points to the current workspace or earlier conversation context ("this file", "that function", "这个 README", "刚才那个").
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

`engines.dsh` in `package.json` (`>=0.2.1-rc.2 <0.4.0-0`) is the only compatibility declaration, and the Harness reads it directly. Once `engines.dsh` is declared, DSH `peerDependencies` are ignored for compatibility, so do not add a second copy of the rule.

This plugin registers **no `systemPrompt` section**, imports no `@deepseek-ai/*` package, and hard-depends on **`connection`** alone — that is what makes it independently installable and removable.

## Development

```bash
npm run test:host        # Host half; needs no dependencies
npm install && npm test  # Full suite: Host + Client (jsdom + React)
```

The Host suite drives the real `index.js` against a stub cordis context and asserts that it activates on a context with no `systemPrompt`. The Client suite renders the real `client.js` through a stub `window.__ModuleLoader__` with real React.

Coding conventions live in [AGENTS.md](AGENTS.md) and project terms in [GLOSSARY.md](GLOSSARY.md).

## License

MIT, see [LICENSE](LICENSE).
