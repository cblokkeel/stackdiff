# stackdiff

Review AI-written code on your machine before you push it. stackdiff shows your
work against its base as a stack of chunks in the browser: commits, staged and
unstaged edits and new files alike, so nothing has to be committed first. The
page follows your files as they change. The coding agent can chunk its own
change with a plan (see below); without one there is one chunk per file, in
path order.

## Install

On macOS or Linux (arm64 or x64):

```sh
curl -fsSL https://stackdiff.cblokkeel.dev/install.sh | sh
```

(The same script lives at
`https://raw.githubusercontent.com/cblokkeel/stackdiff/main/scripts/install.sh`.)

The script downloads the latest release's `stackdiff` for your machine and its
`checksums.txt`, checks the file's sha256 and refuses to install it if they
differ. It puts:

- `stackdiff` in `~/.local/bin` (set `STACKDIFF_BIN_DIR` for another folder,
  `STACKDIFF_VERSION=v0.3.0` for another release). It is one file with the web
  app inside; it needs nothing else but `git` (and `gh` for PRs).
- the agent skill in `~/.agents/skills/stackdiff` (read by Codex, Cursor, Gemini
  CLI and other tools that follow the Agent Skills standard) and in
  `~/.claude/skills/stackdiff` (Claude Code reads only its own folder). It runs
  `stackdiff skill install` for this, which you can rerun at any time.

The binary carries the skill, so the skill always matches the version you run.
`stackdiff skill install` prints one line per folder: written, updated, or
skipped with the reason. It leaves a folder that is a symlink alone.

For any other agent with a shell:

- `stackdiff skill` prints the skill, to paste or pipe where your agent reads it.
- `stackdiff skill --to <dir>` writes it into `<dir>/stackdiff/`.
- Other agents: `npx skills add cblokkeel/stackdiff`.

From source:

```sh
cd stackdiff
bun install
bun run build:web
bun link          # puts `stackdiff` on your PATH
```

Then, in any git repo:

```sh
stackdiff open
```

This starts a review server for the worktree (if one is not already running),
prints its URL and opens it in your browser.

## Uncommitted work

The review compares a snapshot of your working tree with the merge base of
`HEAD` and the base branch. The snapshot holds what is committed, staged,
unstaged and untracked (files git ignores stay out, and so does `.stackdiff/`,
where plans live). stackdiff writes it as a commit with git plumbing in its own
index (`.git/stackdiff/snapshot.index`, copied from yours whenever yours
changes); your index, files and `HEAD` never move. A file git does not track
yet shows an "untracked" tag on its header.

The server takes a snapshot every second and the page updates at once, half
written edits included; the agent pill says when the agent is working. While
the files stay the same no new commit is written. On a repo of 50,000 files a
poll costs about what `git status` does (one `git add --all` into stackdiff's
index, about 80 ms here); `write-tree` and the rest run only when something
changed. A snapshot that any approval, comment, reply, plan or PR points at is
kept under `refs/stackdiff/kept/`, so `git gc` never drops it.

| Key | What it does |
| --- | --- |
| `j` / `k` | Next / previous chunk (`j` on the Overview: the first chunk left to approve) |
| `a` | Approve the chunk and go to the next one left to approve; press again to unapprove |
| `s` | Send your open comments (with an optional summary) |
| `Esc` | Close the comment box or a dialog |
| `⌘↵` | Save a comment or reply, confirm a dialog |

Approval is per chunk and pinned to the chunk's content: a rebase that keeps the
content keeps it approved, and an edit that changes it shows "+1 −1 since
approval" in the rail and opens the chunk on its interdiff (what changed since
the snapshot you approved), with a toggle to the full chunk. The top bar counts
approved chunks ("3/9 approved"), and opening the review lands on the first chunk
left to approve; once every chunk is approved, it lands on the page you last
opened. The change is approved when every chunk is; nothing else approves it. The Diff menu in the top bar
sets Unified / Split and Hide whitespace for every chunk.

Select lines in a diff (click a line number, shift-click another) to comment on
them. A comment is saved at once and shows under its last line, with replies,
Resolve and Unresolve. It follows its lines through later edits; when one of
its lines changes or goes, it turns Outdated, collapses and stays in the chunk
it was written in. The rail marks chunks with open comments, and opening the
review lands on the first of them.

Send comments (`s`) marks every open comment not yet sent. With no agent
session nothing leaves your machine. A chunk with open comments can be approved,
and its comments stay open. The top bar shows no state for the whole change: the
rail and the progress say where each chunk stands.

Chunk approvals, comments, sends, the PRs stackdiff opened and the settings live in
`.git/stackdiff/review.db` (SQLite) as facts, so they survive restarts and stay
on your machine. Nothing is ever posted to GitHub. Two windows on one review
stay in sync. Every write carries the branch and base it was made against, so a
write made just before you switch branches is refused rather than filed under
the wrong change.

## Chunk plans

The agent that wrote the change knows why each line exists, so it chunks the
change itself: it writes `.stackdiff/plan.json` and runs

```sh
stackdiff open --plan .stackdiff/plan.json
```

A plan lists chunks in order, each with an id, a title, a two-line summary,
the earlier chunks it depends on, and the lines it owns per file (the whole
file, or `new` line ranges in your files now and `old` ranges for deleted lines). It can
add Overview notes: a headline, a paragraph, a write-path diagram (nodes and
edges, drawn with [pele](https://pele.run)) and handoffs between chunks. The
exact format is in `skills/stackdiff/SKILL.md`.

stackdiff checks the plan against the diff of a fresh snapshot and never repairs it: a
changed line no chunk owns, a line two chunks own, a dependency on a later or
unknown chunk, or an unknown file makes `open` exit 2 and print the problems
as JSON, and nothing changes. An accepted plan is stored with the snapshot it was
checked at. The rail then reads "chunked by <agent>", the Overview is pinned on
top, the first open lands on it, and each chunk page shows its summary and
links what it relies on.

Later edits keep the plan: each changed line is traced back to the plan's snapshot
through git's own diff and keeps its chunk; a new line joins the chunk of the
nearest planned line in its hunk (so that chunk shows as changed since your
review); a hunk with no planned line goes to a "New changes" chunk at the end;
a chunk whose code is all reverted leaves the rail. Chunk ids never change, so
approvals and comments follow them. The agent sends a new plan to place new
changes.

## Agent sessions

`open --plan` also starts a session: the agent that wrote the change listens
for your review and answers it on your machine. Nothing goes over the network.

```sh
stackdiff open --plan .stackdiff/plan.json   # session s_7f3a09c1 · 5 chunks · opened in stackdiff
stackdiff wait                               # blocks, prints one JSON event per line
# … edit the files, commit nothing …
stackdiff reply c-8f2 --fixed "Sorted once before the transaction opens"
stackdiff wait                               # … until approved or closed
```

| Command | Does | Exits |
|---|---|---|
| `wait [--timeout 30m]` | Blocks until you send something and prints it: `review_comments`, `comment`, `answer`, `chat`, `describe_prs`, `approved`, `closed` | 0 events · 3 timeout · 4 session ended |
| `reply <comment> "<text>" [--fixed \| --question]` | The agent's reply under a comment: a fix (it changed the files for it), a note, or a question. The same reply twice posts once | 0 · 4 session ended · 5 unknown or resolved comment |
| `chat <message> "<text>"` | The agent's answer to a chat message; it shows in that chunk's chat. The same answer twice posts once | 0 · 4 session ended · 6 unknown message |
| `describe <pr> "<markdown>"` | Writes that PR's description on GitHub (`gh pr edit --body`); the PR reads "description written" | 0 · 7 unknown PR |
| `status` | The session, the snapshot under review, and counts of open, sent and addressed comments, as JSON | 0 |
| `close` | Ends the session; the review carries on as a normal local review | 0 |

The agent hears only what you send (R13): Send comments (`s`) hands it every
open comment not yet sent, with your summary; Send to agent on a thread hands
that one at once; your reply on a thread where the agent asked goes at once as
the answer; a chat message goes at once. Approvals and Viewed never go. A thread reads Sent to agent, then
Addressed when the agent replies with `--fixed` (its claim, not your
sign-off), or Agent asked (the rail marks the chunk). A fix points at the
snapshot taken when the agent replies; it covers what changed since the comment
went to the agent, or since the agent's last fix after that. When it changed
lines in another chunk, its reply reads "Addressed in 04 · a1c9e2f" and links to
that chunk; the comment stays where you wrote it. Your reply on an Addressed
or Sent thread reopens it for your next send. Only you resolve. Approving every
chunk does not end the session: the agent keeps waiting for Ship, chat and new
comments until you press End session on its pill in the top bar (its `wait`
exits 4) or it runs `close`; stackdiff never tells the agent to push.

Any other failure exits 1 with the reason on stderr. These commands start the
review server when none runs, and `wait` keeps listening across a server restart.

The top bar shows the agent: waiting (a `wait` is running), working · N comments
· N chat messages · since 14:32 (a `wait` returned them at 14:32 and no new `wait` has
run yet; an agent that died while fixing stays here, so the time tells you how
long it has been), offline · N
queued (no `wait` running: what you send is kept and goes out in order on the
next one), or session ended. Click it to end the session from stackdiff.
Every event has an id and counts as delivered once the next `wait` runs, so an
agent that dies mid-way gets the same events again. `open` without `--plan`
starts no session.

## Chat

Each chunk and the Overview has a chat panel on the right. Type a question and
press Send (or Enter): it goes to the agent at once as a `chat` event, separate from your
comments, sends and approvals. The agent answers with `stackdiff chat <message>
"<text>"` and the answer shows in that chat, live. stackdiff has no model of its
own: chat is a line to the agent that wrote the change. Without a session (a
plain `open`, or after it ended) the input is off and says why; past messages
stay. Chat lives in `review.db` with the chunk's id and never reaches GitHub or
a PR (R07). Chat from a chunk that left the stack shows on the Overview (on chunk
01 without one), marked "from removed chunk".

To ask about some lines, select them and press **Ask in chat** in the comment
box. The lines and anything you typed move to the chat input, where a chip names
them (`Chunk 04 · writer.ts L145–156`; × drops it). The next message takes them:
the agent's `chat` event carries `quote` with the file, side, lines and their
code, as a comment does. The message shows the chip, and clicking it selects
those lines in the chunk's diff and scrolls to them.

## Pull requests

stackdiff ships a stack: one draft PR per chunk, each on the PR of the chunk
below it. Once 01 is approved, **Ship 3 chunks** shows in the top bar. It counts
the approved run from 01 up, with no gap, minus chunks already in a PR: with
01–03 and 05 approved it reads "Ship 3 chunks". Its dialog (**Ship stack**)
starts with its settings, then lists those chunks with the title and branch each one gets
and the PR it sits on ("PR on main", "PR on 01", "PR on 02"), and says what is
left ("04–09 not approved yet: ship them later on top"). **Open 3 PRs**
(Cmd+Enter) opens them, saves the tool for the repo and the branch name and
title for this review; Cancel drops your edits. Comments and approvals never go with the PRs.

- **Stack tool**: Auto (the default; it shows what it picks, e.g. "Auto · git +
  gh"), Graphite, gh stack or git + gh. A tool that can't run says why and can't
  be picked: "gt not installed", "run `gt init` in this repo first" (stackdiff
  never runs `gt init` for you), "gh stack extension not installed", "gh not
  installed".
- **Branch name**: a template with `{chunk}` (the chunk id) and `{n}` (the chunk
  number, `01`); you type the rest. `LIN-482-{chunk}` names the PRs
  `LIN-482-write-batch`, `LIN-482-commit-draft`… The ticket changes per stack, so
  the template is kept per review; a new review starts from the last one used in
  the repo (`{chunk}` the first time). Each row shows its branch as you type.
  Open stays off, with the reason under the field, when the template has an
  unknown field, has neither `{chunk}` nor `{n}` (every PR would get the same
  branch), makes an invalid branch name, gives two PRs the same branch, or names
  the current or base branch. PRs already open keep their branch.
- **Title**: a template with `{title}` (the chunk title), kept like the branch
  name. `WRK-2749: {title}` titles the PRs `WRK-2749: Queue frames in a
  WriteBatch`… Left empty, each PR takes its chunk title. Each row shows its
  title as you type; an unknown field keeps Open off with the reason.
- **Description**: what the agent should follow when it writes each PR's
  description ("Follow .github/pull_request_template.md. Lead with why, list how
  to test, link WRK-2749."), kept like the branch name.

- **Each chunk is its own PR**: stackdiff builds a commit per chunk, the merge
  base plus exactly the lines of that chunk and the ones below it, in a temporary
  index, makes a local branch for it, pushes it to the branch the template names
  (a chunk whose PR was closed ships again on `…-2`) and opens a draft PR titled
  from the title template, its body the chunk summary (or the file it changes, for
  per-file chunks). The rail marks each chunk "in #1290".
- **Your work then sits on top of the PRs.** Once they open, stackdiff checks
  that your files are the top PR plus the chunks left, points `HEAD` at the top
  PR's local branch and reads that commit into the index (like
  `git reset --mixed`). Files on disk never change, so `git status` shows only
  what was not shipped; anything you had staged gets unstaged, as the dialog
  says. If your files don't add up (they changed while shipping, say), the PRs
  stay open, `HEAD` stays where it was and the dialog says why. The review
  follows `HEAD` to the new branch: approvals, comments, chat, the session and
  the PRs stay. The shipped chunks stay in the review, marked "in #1290".
- **More later**: approve more chunks and the button reads **Ship 2 more**; they
  go on top of the last PR (`#1293 → #1292`) and `HEAD` moves up to the new top.
- **Every PR is one commit**: the commit below it plus exactly its chunk's lines,
  the same commit Ship builds.
- **Push #1290** shows when a chunk in it changed since its last push. It
  rebuilds #1290 and every open PR above it, one commit each on the one below,
  and pushes them all in one `git push --atomic`, each branch with
  `--force-with-lease` on the commit stackdiff last pushed there. If someone
  pushed to any of them on GitHub, nothing is pushed and the error names the
  branch. Then it moves the PRs' local branches (one that is no longer where
  stackdiff left it stays put; the branch you are on moves from wherever it is,
  since your files hold its new commit) and resets the index, so `git status`
  stays true. PRs pushed before, with several commits, become one commit on
  their next push.
- **Restack #1291** shows when the PR under it merged: stackdiff fetches the
  base, rebuilds #1291 and the open PRs above it on it, pushes them the same
  way and points #1291 at the base. A chunk whose lines don't apply to the new
  base is refused with the files that conflict.

### Descriptions the agent writes

The PRs open as drafts with the chunk summary as their body. If an agent session
is live, stackdiff then asks the agent to write each description: `wait` prints
a `describe_prs` event with each PR's number, branch, chunk id, title, summary
and files, your Description instructions, and the repo's PR template
(`.github/pull_request_template.md`, `pull_request_template.md` or
`docs/pull_request_template.md`, in lower or upper case) or `null`. The agent
answers with `stackdiff describe <pr> "<markdown>"` per PR, stackdiff runs `gh
pr edit --body` (Graphite PRs are GitHub PRs too), and the PR reads
"description written" in the top bar. With no live session nothing is asked:
**Ask agent for descriptions** shows next to the PRs while an open PR has no
description and sends the same event; it stays off, saying "No agent is
connected", until a session is live.

### When a PR below yours merges

Say #1290 (01) merged and you are on #1292's branch with 04 and up still local.
Press **Restack #1291**: #1291 and #1292 move onto `main` and #1291 points at
it. Your branch moves too, so the review now diffs against the new `main`: 01
leaves the rail (its lines are in `main`), 02 and up stay.

If `main` also has other people's changes, your files don't hold them yet, and
moving your branch would make `git status` show them as undone. Restack then
refuses with "main has changes your files don't: run git pull origin main, then
Restack". Pull (`git stash -u` first and `git stash pop` after if git refuses
because of your edits), then press Restack again: your merge commit goes away
when the branch moves, and the files stay as they are.

Every action runs only when you press it. The status of each PR (Draft,
Published, Waiting for changes · 3, Approved, Merged, Closed) is read from GitHub
with `gh` when the page opens and every minute while it stays open, and shows
next to the branch (several PRs fold into one chip that lists them).
Once every chunk is in a merged or closed PR, Approve and Send comments are off
and the review is read-only; comments and replies still work. When GitHub can't
be reached, the review carries on and PR actions fail with the reason; pressing
Open again keeps the PRs that opened and opens the rest, never one twice.

Auto picks Graphite (`gt`) when it is installed and the repo has
`.git/.graphite_repo_config`, `gh stack` when the extension is installed and the
repo has `.git/gh-stack`, else git + `gh`. `stackdiff stack-tool` prints the one
in use; `stackdiff stack-tool auto|graphite|gh-stack|git` sets it for the repo,
like the dialog's picker. All three need `gh` signed in. The tool opens PRs;
Push and Restack push with git whatever the tool, and point a PR at its new base
with `gh pr edit --base`. With Graphite, `gt` takes the moved branches as they
are (each sits on its parent's tip), and Restack runs `gt track <branch>
--parent <base>` so `gt` knows the PR's new parent.

## Options

- `--base <ref>` diffs against another branch or commit. The default is
  `origin/HEAD`, else `main`, else `master`.
- `--no-browser` prints the URL without opening it.
- `stackdiff stop` stops the server for the current worktree.

Each worktree gets its own server on `127.0.0.1` and a random port. Its info
and log live in `.git/stackdiff/servers/`; when a server starts, the logs of
servers gone for over a week are removed. `open` restarts a server that runs
another version or, from source, other code.

## Try it

```sh
bun run fixture           # or: bun run fixture <empty dir>
```

This makes a throwaway repo with a `feature` branch one commit ahead of
`main`: added, deleted and renamed files, a file with several hunks, a long
line and a nested folder. It prints the `cd ... && stackdiff open` to run next.

## Develop

```sh
bun run dev         # server on :4300 for this repo + Vite with live reload
bun run test
bun run typecheck
```

`bun run dev` passes extra flags to the server, for example
`bun run dev --base HEAD~3`.

`bun run build` (Bun 1.3 or later) compiles one executable per platform into
`dist/bin/` (`stackdiff-darwin-arm64`, `-darwin-x64`, `-linux-x64`,
`-linux-arm64`) with the web app embedded; `bun run build bun-darwin-arm64`
builds only that one.

### Cut a release

1. Set `version` in `package.json` to the new version (say `0.4.0`) and push
   that commit to `main`.
2. Tag it and push the tag:

   ```sh
   git tag v0.4.0
   git push origin v0.4.0
   ```

The tag runs `.github/workflows/release.yml` on Linux: it type-checks, tests,
refuses a tag that differs from `v` plus the `package.json` version, builds the
four executables, writes `checksums.txt` (their sha256) and publishes a GitHub
release with all five files. `install.sh` then picks it up as the latest.

To try the workflow without publishing, run it from the Actions tab (Run
workflow): it builds the same files and attaches them to the run as an artifact.
`STACKDIFF_DOWNLOAD_URL` points `install.sh` at another host laid out like
GitHub releases (`<url>/latest/download/<file>` and
`<url>/download/<version>/<file>`), for testing it against a local server.

## Code map

The code uses [Effect](https://effect.website) 4 and runs on Bun.

| Folder | What it holds |
| --- | --- |
| `src/domain/` | Pure code: Schema types (diff, chunk, stack, plan, review, comments, chat, session, ship, view) and pure functions. No IO. |
| `src/services/` | One service per outside system, each with a real and a test Layer: `git/`, `store/` (SQLite), `stack-tool/` (Graphite, gh stack or git + gh). |
| `src/api/` | The one HttpApi contract the server, CLI and browser share. |
| `src/server/` | Handlers, ChangeState (snapshots the worktree, derives the view, moves `HEAD` after a ship), slices (builds PR commits), the daemon, the static web app. |
| `src/cli/` | The `stackdiff` command: parse, start the server if needed, call, print. |
| `web/` | The Effect UI app: `main.ts` (entry), `App.ts`, `routes.ts`. |
| `web/kit/` | Design-system pieces and CSS (tokens, Button, ChatInput, ChatMessage, ChunkRow, CommentCard, Dialog, FileHeader, Handoff, Kbd, OverviewRow, Tag, ThreadFooter, …). Imports no app code. |
| `web/pages/` | One file per route. |
| `web/components/` | Components no slice owns. |
| `web/change/` | The change slice: API client, live queries, rail, top bar, diff settings, chunk diff, comment threads, chat panel, send, PR actions and status, the wiring diagram. |
| `scripts/` | `dev.ts`, `fixture.ts`, `build.ts` (the executables) and `install.sh`. |
| `skills/stackdiff/` | The agent skill. `build.ts` embeds it in the executables for `stackdiff skill`. |

Imports point one way:

- `domain` imports nothing from the app.
- `services` and `api` import `domain`.
- `server` imports `api`, `services` and `domain`.
- `cli` imports `api` and `domain`, plus `server/daemon` and `server/main` to start and run the
  server, `server/build` to find the skill files, and `services/git` to read the worktree's branch.
- `web` imports `api` and `domain` types.

Tests sit next to the file they test, as `*.test.ts`.
