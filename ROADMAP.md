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

**3. Comments, Send, Approve** — select lines to comment (S-11); the comment is stored with the commit
and the text of its lines, and `relocate` follows the range through `git diff <commit> <head>` hunks, so
it moves with its lines and turns Outdated, for good, once one of them changes or goes (R05, §14 deleted
lines anchor on the old side). Replies, Resolve and Unresolve (S-25, R15). The rail marks chunks with open
comments and the review lands there (S-24). Send comments `S` and Approve `A` record facts; the review
state (Unreviewed, Reviewed with comments, Approved · N open comments) is derived from the content each
verdict covered, so a rebase that keeps the content keeps it (S-13–S-18, §12).
Every write carries the change it was made against and gets 409 when the branch or base moved.

**4a. Chunk plans + Overview** — the agent writes `plan.json` (ordered chunks with ids, titles, two-line
summaries, dependencies and the lines each owns per file, plus Overview notes) and runs
`stackdiff open --plan`. `checkPlan` refuses, never repairs: unowned or twice-owned lines, unknown files,
empty chunks, dependencies on later or unknown chunks, broken overview references (R01, R02, R14, S-35:
exit 2 with the problems as JSON). The accepted plan is stored as a fact with the head and merge base it was
checked at; `planStack` chunks every later head by tracing each changed line back to the plan's head through
`git diff`: lines keep their chunk, new lines join the nearest planned line in their hunk, other hunks go to
"New changes", reverted chunks leave the rail (R03, S-27). A file can be split across chunks; interdiff and
hide-whitespace keep only the chunk's own hunks. The Overview (headline, paragraph, write path drawn with pele,
handoffs) is pinned in the rail and is where the first open lands (S-06); chunk pages show the summary and
what it relies on (S-09). Chunk files are fetched by hash and head; a draft keeps one id until it is saved.

## Next

| # | Feature | Spec | Scope |
|---|---|---|---|
| 4b | Agent sessions | R13, R15, S-36–S-42, section 11 | `wait`, `reply`, `status`, `close`: events with ids, delivered at least once; Sent to agent, Addressed, Agent asked |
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
- An Outdated comment whose chunk left the stack shows nowhere (spec: in the Overview chat, "from removed
  chunk 05"; chat is undecided).
- In a file split across chunks, an interdiff or hide-whitespace hunk that touches two chunks' lines shows in both.
- R11 (the Overview follows the stack) is the agent's job: a new plan replaces the Overview. Nodes whose chunk
  left the rail show without a number.
- §12 "chunk splits in two / two chunks merge" only happen through a new plan; review marks follow the id.
- S-19 (verdict disabled once the PR is merged or closed) waits for PR status (feature 6).
- Comments can't be edited or deleted yet.
- pierre tints the thread row with the line selection while the comment box is open.
- S-07's "if nothing changed, land on the chunk you left": stackdiff does not record the last chunk yet,
  so it lands on the first chunk.

## Open questions

- **Chat (feature 5).** It is the only feature that still needs a model. Options: drop it; send chat
  questions to the agent's session (breaks R13, which keeps chat away from the agent); or keep a
  small built-in model only for chat.
- **Spec R13 vs. chat as agent context** and the spec's own open questions (section 17).
