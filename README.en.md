<p align="center">
  <img src="icon.svg" alt="dsh-chat-polish" width="80">
</p>

<p align="center">
  <a href="README.md">中文</a> | <strong>English</strong>
</p>

# dsh-chat-polish

A DeepSeek Harness plugin: **a sparkle button in the chat composer**. One click rewrites the draft you typed into a clear, complete message and puts it back in the box.

No menu and no settings by default — one click first classifies the draft with a fast decision tree and then polishes it with that single layer's dedicated prompt. There is exactly one optional setting, on the plugin's detail page: the polish model. Leave it alone and nothing changes.

## What it does

- **It picks the layer itself.** One click runs two short calls under a shared timeout (both with thinking turned off when supported): first a quick decision-tree classification, then a single-layer rewrite so rules from other layers never bleed in. The test is what the result must satisfy, not how short the draft is: prose for a human, a question, or a read-only inquiry gets **conservative**; an ordinary task (including polite work requests, copywriting, or visual tweaks) gets **standard**; a dev task with two or more functional/logic requirements, or one whose result must be run or verified, gets **expanded**.
  - **Conservative** restructures only: it completes references and fixes grammar, and adds no requirements, facts or sentences.
  - **Standard** does the same and may also state the output form — what the result should look like and where it goes — but adds no robustness requirements: no edge cases, no error handling, no verification.
  - **Expanded** may add the quality requirements any competent engineer would ask for, meaning requirements and acceptance criteria. It will not add a step that acts on data or a running system: expiring logs, clearing rows, overwriting files, changing live settings.
  - No layer invents specifics (file names, versions, paths, numbers), and none makes a decision that belongs to you.
- **Pasted material survives character for character.** Code, logs, stack traces, quotes, paths and URLs are kept exactly as pasted; only your own words around them are rewritten.
- **AI-flavoured writing is stripped.** A word list plus the sentence shapes that read as machine-written (the vague "not X but Y", three-item padding, dashes faking suspense, customer-service sign-offs, empty closing wishes), distilled from the MIT-licensed Humanizer-zh skill.
- **It asks instead of guessing.** When the draft leaves out something the task cannot run without, it appends one short line asking the assistant to confirm the gap rather than inventing a premise. That line is dropped when the draft carries attachments, since the attachment may already answer it.
- **It checks its own result.** Three assertions: every fact, negation and condition of the draft is still there; nothing in the reply is absent from the draft; every pasted block is identical. Only what fails those three gets rewritten.

## Behaviour

- The icon appears only while the draft has text.
- One click starts a polish; **a second click cancels** the call in flight.
- The result **replaces the draft in place**; an undo arrow appears beside it and restores the pre-polish text until the next edit.
- If you edit the draft while the call is in flight, the result lands as a notice instead of overwriting it.
- Drafts over 8000 characters are refused with a notice.
- A failure surfaces as an error notice and leaves the draft untouched.
- The model follows the session's model selector; when the client reports nothing, the profile default is used. Reasoning effort always turns thinking off when the model offers an off switch (falling back to the model's default otherwise), instead of inheriting a high thinking effort from the conversation.
- The polish model is **one global setting**, exposed only on the plugin's detail page (the DSH settings form does not carry it). It defaults to **Follow the conversation model (default)**, which behaves exactly like the line above; pick a dedicated model and the polish uses only that one, likewise turning thinking off when supported. A new pick takes effect once you press **Save**.
- If the dedicated model has been removed from the profile, a polish fails with an error and leaves the draft untouched instead of quietly falling back; pick another model and save to recover.

## Install

This plugin is **personal: not published to npm and not in the plugin market** — install it from this checkout.

### Plugin manager (desktop app)

Use the plugin manager's local install entry (`install_bundle`) with this package's directory as the target. The desktop profile belongs to the plugin manager; the CLI will not touch it.

### Command line (a profile the CLI owns)

For `web`, `tui`, `headless` or a custom profile, install the local path:

```console
dsh plugin --profile web add /path/to/dsh-chat-polish
```

`dsh plugin --profile <name> <args…>` is a pnpm passthrough, so it needs a working `pnpm` on `PATH`.

## Compatibility

`engines.dsh` in `package.json` (`>=0.2.1-rc.2 <0.3.0-0`) is the only compatibility declaration, and the Harness reads it directly. Once `engines.dsh` is declared, DSH `peerDependencies` are ignored for compatibility, so do not add a second copy of the rule.

This plugin registers **no system-prompt section** and hard-depends on **`connection`** alone — that is what makes it independently installable and removable.

## Development

```bash
npm run test:host        # Host half; needs no dependencies
npm install && npm test  # adds the Client half (jsdom + React)
```

The Host suite drives the real `index.js` against a stub cordis context and asserts that it activates on a context with **no** `systemPrompt`. The Client suite renders the real `client.js` through a stub `window.__ModuleLoader__` with real React; without the devDependencies it **skips** rather than failing.

Coding conventions live in `AGENTS.md`, the project's terms in `GLOSSARY.md`, and the measured evidence behind every prompt rule in `.scratch/polish-prompt/`.

## License

MIT, see `LICENSE`.
