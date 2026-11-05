# Domain Docs

How the engineering skills should consume this repo's domain documentation when
exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one
  `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in. In
  multi-context repos, also check `src/<context>/docs/adr/` for context-scoped
  decisions.
- **`.scratch/<effort>/issues/`**: a resolved ticket is the answer to "why is
  this code like this", and often carries the reproduction that proves the bug
  it fixed.

If any of these files don't exist, **proceed silently**. Don't flag their
absence; don't suggest creating them upfront. The `/domain-modeling` skill
(reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates
them lazily when terms or decisions actually get resolved.

## Layout

This is a **single-context** repo: one plugin, one `GLOSSARY.md`, and one
`docs/adr/` at the root *once a decision needs recording* — that directory has
not been created yet, so the tree below is the intended shape rather than a
listing of what is on disk. There is no `GLOSSARY-MAP.md` and no per-context
split.

```
/
├── GLOSSARY.md
├── docs/
│   ├── adr/             ← not created yet; lazily, on the first real decision
│   ├── agents/          ← the files you are reading
│   └── dsh-ui-spec.md   ← the host's own UI numbers, for plugin authors
├── index.js             ← Host half
├── client.js            ← Client half
└── .scratch/            ← the issue tracker
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal,
a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift
to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're
inventing language the project doesn't use (reconsider) or there's a real gap
(note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than
silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_
