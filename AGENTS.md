# dsh-chat-polish

Guidance for AI agents working in this repository.

## What this repo is

`dsh-chat-polish`, a DeepSeek Harness bundle. It adds an **AI 润色** seat
to the chat composer: one click routes clear drafts locally in under a
millisecond and rewrites them in place using that single layer's isolated
prompt, while ambiguous drafts fall back to single-pass prefix-committed
routing (`[C]`/`[S]`/`[E]`, with `routingMode: 'two-step'` kept for A/B eval).
It was split out of `dsh-prompt-editor`, which used to carry both this feature
and the global-prompt editor.

- `index.js` — Host half: the polish route (`.polish`), the polish rule sets and
  the model-call core.
- `client.js` — Client half: the composer seat in `conversation.input.right`, and
  the locale dictionaries, loaded through `window.__ModuleLoader__` against the
  browser module table.
- The plugin keeps one optional global setting: `polishModel`, a Config schema
  field marked `volatile`, which lands in the profile's `cordis.patch.yml` and
  is read and saved through the Host half's own fetch routes. At its `null`
  default the plugin holds no state at all. The setting is exposed only on the
  plugin's detail page, never in the DSH settings form.

Read `README.md` for behaviour, `docs/agents/domain.md` for where the domain docs
and decision records live, and `docs/dsh-ui-spec.md` before touching anything
visible — this plugin is expected to look like part of the host, not like a
plugin. That spec is copied from `dsh-prompt-editor`; when the host changes,
re-measure there and copy the update here in the same change.

## Before changing code

Run the tests first, so you know whether a failure is yours:

```bash
npm run test:host                                        # Host suite; needs no dependencies
npm test                                                 # Host + Client; needs `npm install` first
node test/eval-tier.mjs offline --strict                 # Offline router/paste/clarify benchmark (default)
node test/eval-tier.mjs offline --corpus=blind --strict  # Offline benchmark (126-draft blind holdout)
```

Constraints that are deliberate, not accidents. Read the surrounding comments
before "fixing" any of them:

- **No `@deepseek-ai/*` imports in this package.** A bundle installed into a
  profile resolves dependencies from the PROFILE, not the shipped tree, so such
  an import makes the plugin fail to load.
- **The Host half registers no system-prompt section and injects no
  `systemPrompt`.** That absence is what makes the package independent: the Host
  test activates it on a minimal stub context.
- **The result cap and the draft cap are the same number.** `MAX_POLISH_CHARS`
  bounds what the button sends and what the route will hand back, so a polish
  that legitimately expanded is not rejected by a smaller limit hiding behind it.
- **思考档位 ids belong to the model, never to a list here.** Polish always
  requests the model's own no-thinking switch (`off` / `none` / `disabled` /
  `disable` / `false` / `0` / `no`, matched case-insensitively against
  `resolveModelInfo`) when available, otherwise falls back to lightweight
  efforts (`minimal` / `low` / `xlow` / `fast` / `instant`) if advertised, and
  leaves the field unset (model default) otherwise; it never forwards the
  session's thinking effort, so polish stays fast and cannot carry a stale or
  unsupported effort id into the call.
- **The polish system prompt is the contract.** Every rule the result must obey
  lives in the stacked KV-prefix-aligned blocks, and `polishChatWrapper`,
  `fixPerspectiveInversion`, and `findMissingFactAnchors` are the code-level
  nets under them for chat replies, perspective inversions, and dropped hard
  facts. Adding a rule means adding it to a block, not to a caller.
- **`engines.dsh` is the only compatibility declaration in this package.**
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
tokens, metrics, controls and copy patterns. The polish chip and its undo arrow
keep the host's round chip geometry — same 28px seat, hover fill and colour step
— so change the button by re-measuring the host first. The glyph itself copies
nothing: it is two concave sparkles, and the concave waist is what stops it
reading as the plus button two chips to its left at 14px.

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

## Working tree conventions

- Line endings are pinned to LF by `.gitattributes`. This machine has a
  system-level `core.autocrlf=true`; do not let it rewrite these files.
- `.scratch/.gitignore` ignores everything and re-allows efforts by name. A new
  effort directory must be added to that allowlist or it will be silently
  untracked.
- Do not commit one-shot probe scripts, asar dumps, `node_modules/`, or
  `HANDOFF.md`-style transient notes.
