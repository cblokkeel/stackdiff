# Roadmap

The product spec and screen designs live in Doop (canvas `pr8_IbMVCQ`, frame "Spec").
Rule and scenario ids below (R04, S-20…) point into that spec.

## Done

**1. Open a branch** — `stackdiff open` starts a server per worktree and shows the branch's diff
against its base, one chunk per file, live over SSE. Rail, chunk page with `@pierre/diffs`, J/K.

**2. Approve chunks + local state** — SQLite at `<git common dir>/stackdiff/review.db` holds facts only
(a chunk approved at a content hash and head, per branch and base; the diff settings). Chunk state, progress and
where to land are derived. A approves and unapproves the chunk and moves to the next one left to approve (R04,
S-08), progress 3/9 approved with the segment bar, "changed since approval" with an interdiff from
`git diff <approved head> <head> -- <files>` (S-26), and the diff settings popover with Unified/Split and hide
whitespace from `git diff -w` (S-12).

**3. Comments, Send** — select lines to comment (S-11); the comment is stored with the commit
and the text of its lines, and `relocate` follows the range through `git diff <commit> <head>` hunks, so
it moves with its lines and turns Outdated, for good, once one of them changes or goes (R05, §14 deleted
lines anchor on the old side). Replies, Resolve and Unresolve (S-25, R15). The rail marks chunks with open
comments and the review lands there (S-24). Send comments `S` records a fact with the head and content it
covered (S-16). The change is approved when every chunk is approved at its current hash; that is derived, never
stored, and only tells an agent session. The top bar shows no state for the whole change (no Unreviewed /
Reviewed with comments pill, by user decision): the rail and progress say it. Every write carries the change it was made against and gets 409 when the branch
or base moved.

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
none) that lasts until the change is approved (the last chunk approved) or closed. What reaches the agent is a log of events with ids, in order
(`review_comments` on Send, `comment` on Send to agent, `answer` when you reply where it asked, `approved`,
`closed`); `wait` long-polls for the undelivered ones and the next `wait` counts them delivered, so nothing is
lost and the offline queue is just the undelivered rows (S-41). `reply` takes one of Note, Fix (`--commit` then, `--fixed` since feature 7) or
Question (`--question`). Comment state gains Sent, Asked and Addressed, derived from the thread's last move;
your reply reopens a thread for the next send, and a thread the agent is in stays at the code that replaced
its lines. The agent pill (waiting, working, offline, ended) is derived from the log and the waits open right
now (S-34–S-42, R13, R15).

**5. Chat per chunk** — each chunk and the Overview has a chat panel (S-10). Send (or Enter) sends the message to the
agent at once as a `chat` event in the session log, like Send to agent on a thread; it touches no comment or
review state. The agent answers with `stackdiff chat <message> "<text>"` and the answer shows in that chat over the
same ChangeView push; the pill counts chat messages beside comments while the agent works. Questions and answers
are facts in the Store keyed by id (an answer points at its question, so it shows on the question's page), carry
the change like every write and never reach GitHub or a PR (R07). Without a live session the input is off and
says why; past messages stay. Chat from a chunk that left the stack shows on the Overview (chunk 01 without one),
marked "from removed chunk". Ask in chat in the comment box moves the selected lines and the typed text to the
chat input, where a chip names them ("Chunk 04 · writer.ts L145–156") until the next message takes them or you drop
them; the lines travel through an app-wide `AskInChat` provider, not the DOM. The question stores them as a `Quote`
(path, range, the commit they were picked at and their text, the same type a comment's anchor is made of, migration
`0015_chat_quotes`), the agent's `chat` event carries them as `quote`, and the chip on the message links to the chunk
with the lines in the URL, where the diff selects and scrolls to them.

**6. PR management** — Shipping makes a stack of PRs, one per chunk (S-20, S-22): Ship (`shipPlan`) takes the
approved prefix (01..k all approved, no gap: `approvedPrefix`) minus what is already in an open or merged PR, and
opens one draft PR per chunk on the PR of the chunk below, titled and described from the chunk. Each PR's commit
is built with git plumbing from the merge base plus exactly the lines of its chunk and the ones below, so your
branch, index and working tree never move while it builds them; its branch comes from the repo's branch name template
(then `{branch}-{chunk}` by default with `{ticket}` and `{branch}`; since feature 7 only `{chunk}` and `{n}`), parsed once into a `BranchTemplate` and
rendered by `branchNames`, which refuses an invalid ref, two PRs on one branch, the current or base branch, or a
missing ticket. Branch names are facts at ship time: open PRs keep theirs. Chunks approved later ship on top ("Ship 2 more"). Every PR is one commit, the commit below it plus its
chunk, built by `buildLevel` (a three-way `merge-tree` of the slices without and with the chunk onto the parent, so
it adds exactly the chunk's lines to whatever the parent holds). Push (S-21) rebuilds the changed PR and every open PR
above it (`rebuildFrom`) and Restack (S-22) does the same on the fetched base, then retargets; both push every branch
in one `git push --atomic` with a `--force-with-lease` per branch on its last pushed commit, so a PR someone else
pushed to refuses the lot. Opened PRs (one
chunk each) and pushes are facts with the chunk hashes they carried; a retried ship keeps the PRs that opened and
opens the rest. GitHub status is read with `gh` every minute while a page is open and kept in memory (S-23); the
review turns read-only once every chunk is in a merged or closed PR (S-19, §13). One `StackTool` service hides
Graphite, `gh stack` and git + `gh`, and tells the dialog which can run here and why not (`toolChoices`). The Ship
stack dialog starts with the tool picker (Auto by default, showing what it picks) and the template, each row showing
its branch as you type; Open saves both as one `ShipSettings` value, replaced whole (`stackdiff stack-tool` sets the
tool too).
Code only, never review data (R12). By user decision this replaces the first build, where Open PR ticked chunks
(pulling in what they depend on) into one PR with a drafted title and description: the goal is a stack, not one PR.

**7. Review uncommitted work** — the agent writes a change and commits nothing; the review head is a snapshot
of the working tree (committed, staged, unstaged and untracked files, not ignored ones, not `.stackdiff/`), a commit
written with git plumbing in stackdiff's own index (`Git.snapshot`), so the user's index, files and HEAD never move.
The index is copied from the user's whenever theirs changes; each 1 s poll runs `git add --all` into it and writes a
new commit only when that index changed (measured on 50,000 files: about what `git status` costs, ~80 ms). The
snapshot's parent is HEAD and its date is HEAD's, so the same files give the same sha, even after a restart. Every
commit a fact points at (`commitsIn`: approvals, comments, fixes, handings, plans, pushes, the approved event) is kept
under `refs/stackdiff/kept/<sha>`. Approvals, comment anchors, interdiffs, 409 checks and sends work on snapshot shas
unchanged; plans, `open` and `close` no longer carry a head (the server checks a plan against a fresh snapshot). The
view lists untracked files and the file header tags them. `reply --fixed` replaces `--commit`: the server stamps the
fix with the snapshot at the reply and the one it started from (`fixedSince`: when the comment was handed to the agent,
or the agent's last fix since then), and "Addressed in 04" diffs the two. Branch names: `{chunk}` and `{n}` only, the
template kept per review (`ship_templates`) and offered from the repo's last one; a template without either field is
refused. After a ship, stackdiff checks the files are the top PR plus the unshipped chunks (`sliceTree` against the
PR's tree), points HEAD at the top PR's local branch and resets the index to it (`git reset --mixed`), so `git status`
shows only what was not shipped. Each shipped PR gets a local branch; Push and Restack move it when it is still at the
last push (HEAD's branch from wherever it is), reset the index when HEAD is on it, and refuse before pushing
anything when HEAD's branch would not match the files. The review
follows HEAD through a `review_moves` fact: the Store resolves a (branch, base) to the review it moved from, so every
fact stays keyed by the first change and nothing is copied.

**Smaller items** — `bun run build` compiles one executable per platform with the web app embedded, a `v*` tag
releases them, and `scripts/install.sh` installs one. `open` restarts a server whose version or code (a hash of the
source, or the build id baked into the executable) changed. Logs of servers gone for over a week are removed when a
server starts. Coming back lands on the first chunk left to approve, or on the page you left once all are approved
(S-07). An agent's fix commit that changed lines in another chunk reads "Addressed in 04 · a1c9e2f" (§10).

## Next

Every planned feature is done; what is left is under Smaller items.

### Decisions behind this order

- **No AI inside stackdiff for chunking.** The coding agent wrote the change and knows why each line
  exists, so it chunks better than a second model reading the diff cold. The agent skill
  (`skills/stackdiff/SKILL.md`) teaches it to write the plan. Without a plan, stackdiff falls back to
  one chunk per file. This also means no API keys and no AI cost.
- **Agent sessions need comments**, so 2 → 3 → 4 is the shortest path to the agent loop.
- **One Approve per chunk, none for the stack.** This departs from spec R08 and S-13–S-18 (one Approve per
  stack, with prompts for unreviewed or changed chunks) by user decision: Mark reviewed and Approve were the
  same act twice. Approval is per chunk; the change is approved when every chunk is, and the agent hears
  `approved` then, once.
- **Chat goes to the agent, like comments; no model in stackdiff.** This departs from spec R13 (chat is never
  sent) by user decision: the agent that wrote the change answers best, and stackdiff stays free of API keys and
  AI cost. Chat still never reaches GitHub (R07).

### PR management: one stack tool, picked per repo

Users stack PRs with different tools. Stackdiff detects which one the repo uses and drives it
through one `StackTool` service, so the Ship stack dialog behaves the same whatever the backend. Stackdiff
opens the stack level by level, bottom up, and stores each PR as it opens.

| Backend | Used when | Opens each level by |
|---|---|---|
| Graphite (`gt`) | `gt` is installed and `.git/.graphite_repo_config` exists | setting the chunk branch, `gt track --parent <lower>`, `gt submit --branch` |
| `gh stack` | the extension is installed and `.git/gh-stack` exists | `git push`, `gh pr create --base <lower>`, `gh stack link` |
| plain git + `gh` | neither of the above | `git push`, `gh pr create --base <lower>` |

Every backend gets commits stackdiff built itself (merge base + each chunk and the ones below), so none of them
rebases or checks out your branch.

The dialog's picker or `stackdiff stack-tool` overrides the detection. A tool that can't run can't be picked
and says why; Graphite without `gt init` reads "run `gt init` in this repo first" (stackdiff never runs it). The
backend is the service's secret: the dialog only sees names and reasons, and the domain (`shipPlan`) and the review
state never know which tool ran.

## Smaller items

- Homebrew tap: not made; the install script and GitHub releases cover macOS and Linux.
- "Addressed in 04" looks only at lines a fix commit added or rewrote, traced to head; a fix that only deletes
  lines, or touches a symbol the comment names without changing its lines, points nowhere (§10 asks for symbols).
- Compiling needs Bun 1.3 or later (1.2's bundler breaks on the `ws` re-export in `@effect/platform-node-shared`).
- Comments from removed chunks show in a list on the Overview (on chunk 01 without one), not inside the Overview
  chat; chat from removed chunks shows in that chat, marked "from removed chunk".
- Chat: there is no `@` file reference, answers don't link other chunks, and a failed send keeps the text with an
  inline error and Send retries it with the same id.
- A chat quote keeps the line numbers it was picked at: after edits above them, its chip jumps to where they were,
  not where they moved (comments follow their lines; quotes don't). Lines picked two snapshots ago can't be sent
  (409); drop the chip or pick them again.
- R11 (the Overview follows the stack) is the agent's job: a new plan replaces the Overview. Nodes whose chunk
  left the rail read "not in the stack".
- §12 "chunk splits in two / two chunks merge" only happen through a new plan; approvals follow the id.
- PR comment count is issue comments plus reviews that commented or asked for changes; inline review comments
  need the GitHub API and are not counted.
- After a rebase onto a newer base, the lowest PR must be pushed (it moves onto the new base) before the next one opens.
- Graphite: `gt track` takes the built branches (checked with gt 1.7.14), but `gt submit` wants each branch on its
  parent's tip, so it refuses once local `main` moves past the branch's merge base; the error shows in the dialog.
  Push and Restack never run `gt submit`: `gt` accepts branches moved by git while each sits on its parent's tip
  (gt 1.7.14 updates its metadata on the next `gt log`), and a branch moved off its parent reads "diverged" until
  `gt track`, which Restack runs. Graphite's site learns the new base from GitHub (`gh pr edit --base`).
  `gh stack link` is checked against its README only; a failed link keeps the PR and is logged.
- A retried ship rebuilds the same commit only when commits are not GPG-signed (a signature carries a time).
- Shipping one PR per chunk dropped the facts of PRs that held several chunks or the whole branch (migration
  `0010_prs_one_chunk`); those PRs stay on GitHub, and their chunks read as not shipped.
- A chunk whose PR was closed ships again on its branch name plus `-2`, since the closed PR's branch may still exist.
- Kept snapshots are never pruned: `refs/stackdiff/kept/` grows with every review. Drop them with
  `git for-each-ref --format='delete %(refname)' refs/stackdiff | git update-ref --stdin`.
- The live snapshot is only kept once a fact points at it; a server left with no edits for over two weeks while
  `git gc` runs could lose it until the next edit or restart writes it again.
- Each poll scans the worktree (`git add --all`); there is no file watcher or fsmonitor use yet.
- The untracked list is read when the snapshot changes; `git add` of a new file with no edit updates the tag on
  the next change of the user's index.
- `.stackdiff/` stays out of the snapshot even if the repo tracks it.
- "Addressed in 04" covers everything that changed between the comment's handing (or the agent's previous fix) and
  the reply: an agent that fixes two comments before replying to either shows both fixes on the second reply.
  Fixes from before `--fixed` (old `--commit` replies) point nowhere.
- Restack needs the base in your files when the base has changes besides the merged PRs (`git pull origin main`);
  the merge commit goes away when Restack moves your branch. Push refuses the same way when the PR below holds
  commits your files don't.
- Push of a PR that sits on the base needs HEAD on the stack: from elsewhere stackdiff can't tell which base it
  goes on and refuses.
- If GitHub refuses the retarget after Restack pushed, the push counts and Restack stays to retarget again.
- A PR above that sits on a closed PR is rebuilt on the PR below the closed one, but its GitHub base stays the
  closed PR's branch.
- When HEAD can't move after a ship (the files don't add up), the PRs stay open and HEAD stays; the next Open moves it.
- The interdiff note still says "the commit you approved" for a snapshot.
- Comments can't be edited or deleted yet.
- An agent that dies while working shows "working" until its next `wait`: the server only sees open requests.
- Events name chunks by id (`commit-draft`), not by number, since numbers change.
- pierre tints the thread row with the line selection while the comment box is open.

## Open questions

- The spec's own open questions (section 17), such as turning a chat answer into a comment.
