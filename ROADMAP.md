# Roadmap

The product spec and screen designs live in Doop (canvas `pr8_IbMVCQ`, frame "Spec").
Rule and scenario ids below (R04, S-20…) point into that spec.

## Done

**1. Open a branch** — `stackdiff open` starts a server per worktree and shows the branch's diff
against its base, one chunk per file, live over SSE. Rail, chunk page with `@pierre/diffs`, J/K.

**2. Mark reviewed + local state** — SQLite at `<git common dir>/stackdiff/review.db` holds facts only
(a chunk marked at a content hash and head, per branch and base; the diff settings). Review state,
progress and where to land are derived. M marks and unmarks (R04, S-08), progress 3/9 with the segment
bar, "changed since your review" with an interdiff from `git diff <reviewed head> <head> -- <files>`
(S-26), and the diff settings popover with Unified/Split and hide whitespace from `git diff -w` (S-12).

## Next

| # | Feature | Spec | Scope |
|---|---|---|---|
| 3 | Comments, Send, Approve | R05, R06, S-11, S-13–S-19, S-24–S-25 | comment on a line range; anchored to code, Outdated when lines go; replies and resolve; Send comments (S); Approve (A) pinned to the head you saw |
| 4 | Agent sessions + chunk plans + Overview | R01–R03, R11, R13–R15, S-34–S-42, sections 11 and 12 | `open --plan`, `wait`, `reply`, `status`, `close`; the agent chunks its own change in `plan.json` and stackdiff only checks it (R01–R02) and refuses a bad plan; new commits keep hunks in their chunks by content match, new hunks land in a "new changes" chunk or an updated plan; the Overview (wiring nodes, handoffs) comes from the plan as typed data, drawn with `pele` |
| 5 | Chat per chunk | S-10 | open question, see below |
| 6 | PR management | section 08, S-20–S-23, section 13 | Open PR dialog (ship some chunks, dependencies ticked), stacked PRs, PR status read from GitHub; code only, never review data (R12) |

### Decisions behind this order

- **No AI inside stackdiff for chunking.** The coding agent wrote the change and knows why each line
  exists, so it chunks better than a second model reading the diff cold. The agent skill
  (`skills/stackdiff/SKILL.md`) teaches it to write the plan. Without a plan, stackdiff falls back to
  one chunk per file. This also means no API keys and no AI cost.
- **Agent sessions need comments**, so 2 → 3 → 4 is the shortest path to the agent loop.

### PR management: one stack tool, picked per repo

Users stack PRs with different tools. Stackdiff detects which one the repo uses and drives it
through one `StackTool` service, so the Open PR dialog behaves the same whatever the backend.

| Backend | Used when | Ships chunks by |
|---|---|---|
| Graphite (`gt`) | the repo is initialised for Graphite | creating and submitting a Graphite stack |
| `gh stack` | the `gh stack` extension is installed and the repo uses it | creating the stacked branches and PRs through `gh stack` |
| plain git + `gh` | neither of the above | pushing a branch per shipped slice and `gh pr create --base <lower branch>` |

A setting overrides the detection. The backend is the service's secret: the dialog, the domain
(`shipSelection`) and the review state never know which tool ran.

## Smaller items

- Packaging: `bun build --compile` per platform, GitHub releases, install script, Homebrew tap.
- Server restarts in dev when the code changed, not only the version.
- Clean up old daemon log files in `.git/stackdiff/servers/`.
- Interdiff once a file is split across chunks (feature 4): `git diff` by path covers the whole file.
- S-07's "if nothing changed, land on the chunk you left": stackdiff does not record the last chunk yet,
  so it lands on the first chunk.

## Open questions

- **Chat (feature 5).** It is the only feature that still needs a model. Options: drop it; send chat
  questions to the agent's session (breaks R13, which keeps chat away from the agent); or keep a
  small built-in model only for chat.
- **Spec R13 vs. chat as agent context** and the spec's own open questions (section 17).
