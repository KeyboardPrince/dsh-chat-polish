# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`.

This repo has **no git remote** and is maintained as a local bundle, so there is
no GitHub/GitLab issue list to write to. Local markdown is the tracker.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`, when the effort has one. Some
  efforts are a single ticket, and some lead with a `README.md` instead; look at
  the directory rather than assuming the file.
- Implementation issues are one file per ticket at
  `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a
  single combined tickets file
- Triage state is recorded as a `Status:` line near the top of each issue file
  (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a
  `## Comments` heading

## A ticket is a snapshot, not a mirror

Test counts, line numbers, file paths and UI descriptions inside a ticket or a
spec were true of the commit that resolved it. Later work moves lines, replaces
controls and deletes files, and that is normal — it does not make the ticket
wrong, and it is not a reason to edit it. **Never "fix" one of those numbers.**
What the record is worth is what the author saw at the time.

So: judge the CURRENT state by reading the code. Where an effort's conclusion was
later overturned — a design it rejected that shipped anyway, a mechanism it
described that was replaced — say so in one line near the top of that file, and
leave the body alone.

Two things are live state rather than history, and those do get corrected:

- the `Status:` line, which is the tracker talking, not the author;
- a summary table that presents itself as the effort's current standing.

## Tracking policy

`.scratch/.gitignore` ignores everything and re-allows specific efforts by name.
**When you start a new effort, add its directory to that allowlist**, or its
decision record will be silently untracked:

```gitignore
!<feature-slug>/
!<feature-slug>/**
```

Tracked: the decision record (the spec, the tickets, reproduction data).
Ignored: one-shot probe scripts, asar dumps, `.bak` copies.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if
needed), and add the directory to the `.scratch/.gitignore` allowlist.

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or
the issue number directly.
