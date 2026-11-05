# dsh-chat-polish

A Harness bundle that puts an **AI 润色** button in the chat composer. It is the
polish half of `dsh-prompt-editor`, split out so the two can be installed,
versioned and removed independently.

## What it does

- **AI 润色 in the chat composer.** A magic-wand icon in the input bar's tool
  row (the plugin seat left of the model selector) rewrites what you typed into
  a clear, complete message — completing vague wording and untangling sentences
  without changing your intent or language — and replaces the draft in place.
  The model and 思考档位 are whatever the session's model selector reports (the
  Client sends them with the request, because a Host fetch route sees no Session
  identity); no selection falls back to the profile default, and a missing
  effort keeps the 自动 rule. There is no process block: only the icon itself
  spins. It appears only when the draft has text, clicking it again cancels the
  in-flight call, a draft edited mid-flight makes the result land as a notice
  instead of an overwrite, and a 撤销 arrow beside the icon restores the
  pre-polish text until the next edit. Drafts over 8000 characters are refused
  with a notice, and a failure surfaces as an error notice with the draft
  untouched.
- **Four polish modes, picked from the icon's menu.** A right click on the
  magic-wand icon — or the Menu key, or Shift+F10 — opens a menu listing `auto`,
  `conservative`, `standard` and `expand`, with the current one checked; a left
  click is still the polish. The choice is stored as `polishMode` (default
  `auto`) and the next click uses it. `auto` first decides what the draft is —
  an instruction, a question, or prose written for a human — then rewrites it
  that way, judging by what the result must satisfy rather than by how short the
  draft is: prose, questions and requests that want an answer rather than work
  get `conservative`, an ordinary task gets `standard`, and a task with two or
  more concrete requirements, or one whose result must be run or verified, gets
  `expand`.
  `conservative` only restructures: it completes references, fixes grammar, but
  adds no requirements, facts or sentences. `standard` restructures the same way
  and may also pin down the output form — the format the result should take and
  where it should go — but adds no robustness requirements: no edge cases, no
  error handling, no verification. `expand` may add those general quality
  requirements any competent engineer would ask for — requirements and
  acceptance criteria, never a step that acts on data or a running system
  (expiring logs, clearing rows, overwriting files, changing live settings). No
  layer invents specifics such as file names, versions, paths or numbers, and
  none makes a choice that belongs to the user. Every mode keeps pasted code, logs and quotes
  byte-for-byte, strips AI-flavoured phrasing (a word list and the sentence
  shapes that actually read as machine-written, distilled from the MIT-licensed
  Humanizer-zh skill), and checks its own result against a fixed list before
  answering. When `standard` or `expand` is in play — including `auto` when it
  routes there — and the draft leaves out something the task cannot run without,
  it does not guess: it ends the draft with one short line asking the assistant
  to confirm the gap; that line is dropped when the draft carries attachments,
  since the attachment may already answer it.
- **It never touches the system prompt.** No section is registered and no
  assembly is read; the only model call this plugin makes is the one a click
  asks for.

## Where state lives

```
$DSH_HOME/dsh-chat-polish/settings.json
```

The polish mode is the only remembered setting:
`{ "polishMode": "auto" | "conservative" | "standard" | "expand" }`, written
atomically. It is chosen from the magic-wand icon's menu. An unrecognized
`polishMode` reads as `auto` rather than failing the plugin, and a save that
omits the field keeps the stored value.

Writes are serialized and each write uses its own temporary file, so two
overlapping saves cannot interleave into a corrupt file. Hand edits to this file
are picked up without a reload; the directory it lives in is watched, and a
missing directory is retried until it appears (a first run has none).

The file lives in its own directory on purpose: it is shared with no other
plugin, because two writers on one settings file was a corruption path once.

## Layout

| File | Role |
|---|---|
| `index.js` | Host: the state and polish routes, the polish rule sets, and the model-call core |
| `client.js` | Client: the composer seat, the icon's mode menu, and the locale dictionaries |
| `cordis.patch.yml` | Inserts the single Host row; no section, so no `order` |
| `locale/en.json`, `locale/zh.json` | Display metadata (title/description) |
| `icon.svg` | Plugin Manager card icon |
| `GLOSSARY.md` | The project terms, so code, tickets and UI agree |
| `test/` | Self-tests; not shipped in the package |
| `docs/dsh-ui-spec.md` | The host's own UI numbers — copied from `dsh-prompt-editor`, where they are measured |
| `docs/agents/` | Repo conventions for AI agents (tracker, triage, domain docs) |

## Tests

```bash
npm test          # Host + Client suites
npm run test:host # Host only, no dependencies needed
```

The Host suite drives the real `index.js` against a stub cordis context, with
`DSH_HOME` redirected to a fresh temp directory per test. It needs no
dependencies, and it asserts that activation works on a context with **no**
`systemPrompt` — the property that makes this plugin independent.

The Client suite renders the real `client.js` through a stub
`window.__ModuleLoader__` and real React, and needs the devDependencies:

```bash
npm install
```

Without them that suite **skips** (with a message saying so) rather than
failing, so `node --test` stays usable on a bare checkout.

## Install

From the agent: `plugin_manager` with `action: "install_bundle"` and this
package's directory as the target. This is the route for the desktop app, whose
profile the CLI will not touch.

The CLI route, for a profile the CLI owns (`web`, `tui`, `headless`, or a custom
one). Note that `dsh plugin` is a pnpm passthrough, not a plugin subcommand of
its own:

```bash
dsh plugin --profile web add /path/to/dsh-chat-polish
```

`dsh plugin --profile <name> <args…>` forwards `<args…>` to pnpm inside the
profile directory — `add <pkg>`, `remove <pkg>`, `why <pkg>` — so it needs a
working `pnpm` on `PATH`.

## Compatibility

`package.json` declares `engines.dsh` (`>=0.2.1-rc.2 <0.3.0-0`), which is the
field the Harness actually enforces. Declaring `engines.dsh` makes the Harness
ignore DSH `peerDependencies` for compatibility purposes, so this is the single
source of truth for the supported range.
