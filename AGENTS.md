# dsh-chat-polish

Guidance for AI agents working in this repository.

## What this repo is

`@local/dsh-chat-polish`, a DeepSeek Harness bundle. It adds an **AI 润色** seat
to the chat composer, whose icon's menu picks the polish layer. It was split out
of `dsh-prompt-editor`, which used to carry both this feature and the
global-prompt editor; the two are now independent packages with independent
state files.

- `index.js` — Host half: the state route (`.state`) and the polish route
  (`.polish`), plus the polish rule sets and the model-call core.
- `client.js` — Client half: the composer seat in `conversation.input.right`, the
  mode menu that a right click (or the Menu key / Shift+F10) opens on its icon,
  and the locale dictionaries, loaded through `window.__ModuleLoader__` against
  the browser module table.
- State lives at `$DSH_HOME/dsh-chat-polish/settings.json`.

Read `README.md` for behaviour, `docs/agents/domain.md` for where the domain docs
and decision records live, and `docs/dsh-ui-spec.md` before touching anything
visible — this plugin is expected to look like part of the host, not like a
plugin. That spec is copied from `dsh-prompt-editor`; when the host changes,
re-measure there and copy the update here in the same change.

## Before changing code

Run the tests first, so you know whether a failure is yours:

```bash
npm run test:host   # Host suite; needs no dependencies
npm test            # Host + Client; needs `npm install` first
```

Constraints that are deliberate, not accidents. Read the surrounding comments
before "fixing" any of them:

- **No `@deepseek-ai/*` imports in this package.** A bundle installed into a
  profile resolves dependencies from the PROFILE, not the shipped tree, so such
  an import makes the plugin fail to load.
- **The Host half registers no system-prompt section and injects no
  `systemPrompt`.** That absence is what makes the package independent: the Host
  test activates it on a stub context that has only `connection`.
- **The state file is this plugin's own.** Do not move its one field into
  another plugin's settings file: two writers on one file is the corruption path
  the original repo already fixed once.
- **The result cap and the draft cap are the same number.** `MAX_POLISH_CHARS`
  bounds what the button sends and what the route will hand back, so a polish
  that legitimately expanded is not rejected by a smaller limit hiding behind it.
- **思考档位 ids belong to the model, never to a list here.** The route asks for
  the level the Client reported only after confirming the picked model reports
  it, and falls back to 自动 instead of failing; a level the model does not offer
  would otherwise fail opaquely inside the adapter.
- **The polish system prompt is the contract.** Every rule the result must obey
  lives in the stacked blocks, and `polishChatWrapper` is the code-level net
  under them for the chat-reply failure mode. Adding a rule means adding it to a
  block, not to a caller.
- **`engines.dsh` is the only compatibility declaration in this package.**
- **The mode menu's panel is `fixed`, opens upward from the icon, and
  corrects its placement by measured delta.** All three look like
  simplifications waiting to be undone, and all three were real bugs (see the
  comments in `client.js`). It opens upward because its anchor is the composer
  icon in the bottom row, where a downward panel lands past the bottom of the
  window.
- **The composer seat's hooks stay above the empty-draft early return.** A hook
  after a conditional return changes the hook count the moment the draft
  empties (a send clears it), React throws, and the slot error boundary
  abdicates the entry for good.

## Agent skills

### Issue tracker

Issues and specs live as markdown under `.scratch/<effort>/`; this repo has no
git remote, so local markdown is the tracker. See
`docs/agents/issue-tracker.md`.

### Triage labels

The five default roles, unchanged: `needs-triage`, `needs-info`,
`ready-for-agent`, `ready-for-human`, `wontfix`. See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root, plus `docs/adr/` once a
decision actually needs recording. Creating that directory lazily is the point.
See `docs/agents/domain.md`.

## UI work

Everything visible in the composer follows `docs/dsh-ui-spec.md`: the host's own
tokens, metrics, controls and copy patterns. The polish icon and its undo arrow
are field-for-field copies of the host's round chip buttons, and the mode menu is
a copy of the host's radio menu — change them only after re-measuring the host.

## Keeping up with DSH

The supported range is declared in `package.json#engines.dsh` and is the single
source of truth — declaring `engines.dsh` makes the Harness ignore DSH
`peerDependencies` for compatibility, so do not add those as a second copy of
the rule.

When a DSH update lands, the things that check the contract are:

- `npm run test:host` — the Host half drives the real `index.js` against a stub
  cordis context. A changed service surface (`connection.fetch.register`,
  `ctx.effect` semantics, `llm.stream` chunks) shows up here.
- `npm test` — the Client half renders the real `client.js` through a stub
  `__ModuleLoader__` with real React. A changed slot, projection or locale
  contract shows up here.

Bump the package `version` in the same commit as any adapter change — including
a change to a route's payload, or to how this plugin reads model metadata.

## Working tree conventions

- Line endings are pinned to LF by `.gitattributes`. This machine has a
  system-level `core.autocrlf=true`; do not let it rewrite these files.
- `.scratch/.gitignore` ignores everything and re-allows efforts by name. A new
  effort directory must be added to that allowlist or it will be silently
  untracked.
- Do not commit one-shot probe scripts, asar dumps, `node_modules/`, or
  `HANDOFF.md`-style transient notes.
