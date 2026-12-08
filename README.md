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
prints its URL and opens it in your browser. `j` / `k` move between chunks.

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
| `src/domain/` | Pure code: Schema types (diff, chunk, stack, view) and pure functions. No IO. |
| `src/services/` | One service per outside system, each with a real and a test Layer. Today: `git/`. |
| `src/api/` | The one HttpApi contract the server, CLI and browser share. |
| `src/server/` | Handlers, the Sync loop that watches the branch, the daemon, the static web app. |
| `src/cli/` | The `stackdiff` command: parse, start the server if needed, call, print. |
| `web/` | The Effect UI app: `main.ts` (entry), `App.ts`, `routes.ts`. |
| `web/kit/` | Design-system pieces and CSS (tokens, ChunkRow, FileHeader, Kbd). Imports no app code. |
| `web/pages/` | One file per route. |
| `web/components/` | Components no slice owns. |
| `web/change/` | The change slice: API client, live queries, rail, top bar, chunk diff. |
| `scripts/` | `dev.ts` and `fixture.ts`. |

Imports point one way:

- `domain` imports nothing from the app.
- `services` and `api` import `domain`.
- `server` imports `api`, `services` and `domain`.
- `cli` imports `api` and `domain`, plus `server/daemon` to start the server.
- `web` imports `api` and `domain` types.

Tests sit next to the file they test, as `*.test.ts`.

## What's next

- Mark chunks reviewed, with state kept in a local SQLite file
- Comments on lines and ranges
- Agent sessions: the agent opens a review, waits, and answers comments
- AI chunking into ordered, reviewable steps, plus an overview page
- Chat with the agent from the review page
- PR management
