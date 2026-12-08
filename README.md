# stackdiff

Review AI-written code on your machine before you push it. stackdiff shows the
current branch's diff against its base as a stack of chunks in the browser.
For now there is one chunk per file, in path order, and the page follows new
commits as you make them.

## Install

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

| Key | What it does |
| --- | --- |
| `j` / `k` | Next / previous chunk |
| `m` | Mark the chunk reviewed and go to the next one left to review; press again to unmark |
| `s` | Send your open comments (with an optional summary) |
| `a` | Approve the change |
| `Esc` | Close the comment box or a dialog |
| `⌘↵` | Save a comment or reply, confirm a dialog |

Reviewed is pinned to the chunk's content: a rebase that keeps the content keeps
it reviewed, and a commit that changes it shows "+1 −1 since review" in the rail
and opens the chunk on its interdiff (what changed since the commit you
reviewed), with a toggle to the full chunk. The top bar counts reviewed chunks,
and opening the review lands on the first chunk left to review. The Diff menu in
the top bar sets Unified / Split and Hide whitespace for every chunk.

Select lines in a diff (click a line number, shift-click another) to comment on
them. A comment is saved at once and shows under its last line, with replies,
Resolve and Unresolve. It follows its lines through later commits; when one of
its lines changes or goes, it turns Outdated, collapses and stays in the chunk
it was written in. The rail marks chunks with open comments, and opening the
review lands on the first of them.

The top bar shows the review state. Send comments (`s`) marks every open
comment not yet sent and turns the state to "Reviewed with comments" until the
content changes. With no agent session nothing leaves your machine. Approve (`a`)
pins your approval to the content you saw and shows its commit ("Approved
a1c9e2f · 2 open comments"): a rebase, squash or reword keeps it, a real change
returns the review to Unreviewed.
It asks first when chunks are unreviewed, or when chunks changed since you
opened the review; "Approve anyway" then approves the commit you opened.

Review marks, comments, sends, approvals and the diff settings live in
`.git/stackdiff/review.db` (SQLite) as facts, so they survive restarts and stay
on your machine. Nothing is ever posted to GitHub. Two windows on one review
stay in sync. Every write carries the branch and base it was made against, so a
write made just before you switch branches is refused rather than filed under
the wrong change.

- `--base <ref>` diffs against another branch or commit. The default is
  `origin/HEAD`, else `main`, else `master`.
- `--no-browser` prints the URL without opening it.
- `stackdiff stop` stops the server for the current worktree.

Each worktree gets its own server on `127.0.0.1` and a random port. Its info
and log live in `.git/stackdiff/servers/`.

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

## Code map

The code uses [Effect](https://effect.website) 4 and runs on Bun.

| Folder | What it holds |
| --- | --- |
| `src/domain/` | Pure code: Schema types (diff, chunk, stack, review, comments, view) and pure functions. No IO. |
| `src/services/` | One service per outside system, each with a real and a test Layer: `git/`, `store/` (SQLite). |
| `src/api/` | The one HttpApi contract the server, CLI and browser share. |
| `src/server/` | Handlers, ChangeState (watches the branch and derives the view), the daemon, the static web app. |
| `src/cli/` | The `stackdiff` command: parse, start the server if needed, call, print. |
| `web/` | The Effect UI app: `main.ts` (entry), `App.ts`, `routes.ts`. |
| `web/kit/` | Design-system pieces and CSS (tokens, Button, ChunkRow, CommentCard, Dialog, FileHeader, Kbd, Tag, ThreadFooter, …). Imports no app code. |
| `web/pages/` | One file per route. |
| `web/components/` | Components no slice owns. |
| `web/change/` | The change slice: API client, live queries, rail, top bar, diff settings, chunk diff, comment threads, send and approve. |
| `scripts/` | `dev.ts` and `fixture.ts`. |

Imports point one way:

- `domain` imports nothing from the app.
- `services` and `api` import `domain`.
- `server` imports `api`, `services` and `domain`.
- `cli` imports `api` and `domain`, plus `server/daemon` to start the server.
- `web` imports `api` and `domain` types.

Tests sit next to the file they test, as `*.test.ts`.

## What's next

- Agent sessions: the agent opens a review, waits, and answers comments
- AI chunking into ordered, reviewable steps, plus an overview page
- Chat with the agent from the review page
- PR management
