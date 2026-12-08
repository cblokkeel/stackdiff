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

**4b. Agent sessions** — `open --plan` starts a session (the plan is what marks an agent; a plain `open` has
none) that lasts until Approve or close. What reaches the agent is a log of events with ids, in order
(`review_comments` on Send, `comment` on Send to agent, `answer` when you reply where it asked, `approved`,
`closed`); `wait` long-polls for the undelivered ones and the next `wait` counts them delivered, so nothing is
lost and the offline queue is just the undelivered rows (S-41). `reply` takes one of Note, Fix (`--commit`) or
Question (`--question`). Comment state gains Sent, Asked and Addressed, derived from the thread's last move;
your reply reopens a thread for the next send, and a thread the agent is in stays at the code that replaced
its lines. The agent pill (waiting, working, offline, ended) is derived from the log and the waits open right
now (S-34–S-42, R13, R15).

**6. PR management** — Open PR (S-20) ships the ticked chunks as a commit built with git plumbing from the
merge base plus exactly their lines, so your branch, index and working tree never move; ticking pulls in what a
chunk depends on (`shipSelection`), title and description are drafted from the summaries. Later PRs stack on the
last one (S-22), Push sends one new commit when a shipped chunk changed (S-21), Restack merges the base into a PR
whose lower PR merged and retargets it. Opened PRs and pushes are facts with the chunk hashes they carried; GitHub
status is read with `gh` every minute while a page is open and kept in memory (S-23); the review turns read-only once every chunk is in
a merged or closed PR (S-19, §13). One `StackTool` service hides Graphite, `gh stack` and git + `gh`, picked per
repo or by `stackdiff stack-tool`. Code only, never review data (R12).

**Smaller items** — `bun run build` compiles one executable per platform with the web app embedded, a `v*` tag
releases them, and `scripts/install.sh` installs one. `open` restarts a server whose version or code (a hash of the
source, or the build id baked into the executable) changed. Logs of servers gone for over a week are removed when a
server starts. Coming back lands on the first chunk left to review, or on the page you left once all are reviewed
(S-07). An agent's fix commit that changed lines in another chunk reads "Addressed in 04 · a1c9e2f" (§10).

## Next

| # | Feature | Spec | Scope |
|---|---|---|---|
| 5 | Chat per chunk | S-10 | open question, see below |

### Decisions behind this order

- **No AI inside stackdiff for chunking.** The coding agent wrote the change and knows why each line
  exists, so it chunks better than a second model reading the diff cold. The agent skill
  (`skills/stackdiff/SKILL.md`) teaches it to write the plan. Without a plan, stackdiff falls back to
  one chunk per file. This also means no API keys and no AI cost.
- **Agent sessions need comments**, so 2 → 3 → 4 is the shortest path to the agent loop.

### PR management: one stack tool, picked per repo

Users stack PRs with different tools. Stackdiff detects which one the repo uses and drives it
through one `StackTool` service, so the Open PR dialog behaves the same whatever the backend.

| Backend | Used when | Opens a slice by |
|---|---|---|
| Graphite (`gt`) | `.git/.graphite_repo_config` exists | setting the slice branch, `gt track --parent <lower>`, `gt submit --branch` |
| `gh stack` | the extension is installed and `.git/gh-stack` exists | `git push`, `gh pr create --base <lower>`, `gh stack link` |
| plain git + `gh` | neither of the above | `git push`, `gh pr create --base <lower>` |

Every backend gets a commit stackdiff built itself (merge base + the ticked chunks), so none of them rebases or
checks out your branch.

`stackdiff stack-tool` overrides the detection. The backend is the service's secret: the dialog, the domain
(`shipSelection`) and the review state never know which tool ran.

## Smaller items

- Homebrew tap: not made; the install script and GitHub releases cover macOS and Linux.
- "Addressed in 04" looks only at lines a fix commit added or rewrote, traced to head; a fix that only deletes
  lines, or touches a symbol the comment names without changing its lines, points nowhere (§10 asks for symbols).
- Compiling needs Bun 1.3 or later (1.2's bundler breaks on the `ws` re-export in `@effect/platform-node-shared`).
- Comments from removed chunks show in a list on the Overview (on chunk 01 without one), not in the Overview
  chat as "from removed chunk 05" (chat is undecided).
- R11 (the Overview follows the stack) is the agent's job: a new plan replaces the Overview. Nodes whose chunk
  left the rail read "not in the stack".
- §12 "chunk splits in two / two chunks merge" only happen through a new plan; review marks follow the id.
- PR comment count is issue comments plus reviews that commented or asked for changes; inline review comments
  need the GitHub API and are not counted.
- After a rebase onto a newer base, the lowest PR must be pushed (it merges the new base in) before the next one opens.
- Graphite: `gt track` takes the built branches (checked with gt 1.7.14), but `gt submit` wants each branch on its
  parent's tip, so it refuses once local `main` moves past the branch's merge base; the error shows in the dialog.
  `gh stack link` is checked against its README only; a failed link keeps the PR and is logged.
- A retried Open PR rebuilds the same commit only when commits are not GPG-signed (a signature carries a time).
- Comments can't be edited or deleted yet.
- An agent that dies while working shows "working" until its next `wait`: the server only sees open requests.
- Events name chunks by id (`commit-draft`), not by number, since numbers change.
- pierre tints the thread row with the line selection while the comment box is open.

## Open questions

- **Chat (feature 5).** It is the only feature that still needs a model. Options: drop it; send chat
  questions to the agent's session (breaks R13, which keeps chat away from the agent); or keep a
  small built-in model only for chat.
- **Spec R13 vs. chat as agent context** and the spec's own open questions (section 17).
