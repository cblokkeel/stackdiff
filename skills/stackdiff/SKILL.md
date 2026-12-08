---
name: stackdiff
description: Hand a finished change to the user for local review with stackdiff. Write a chunk plan for the change and open the review UI on the current branch, so the user reads the diff in the browser as an ordered stack of chunks with an overview. Use when you finish a change over ~300 lines, when the user asks to review your work locally, or mentions stackdiff.
---

stackdiff shows the current branch's diff against its base in the browser, as
an ordered stack of chunks. You chunk your own change with a plan; stackdiff
checks it and refuses a bad one, it never fixes it. It only reads git: never
commit, branch or stage anything for it.

If `stackdiff` is not found, tell the user to run `bun link` in the stackdiff
repo, then stop.

## 1. Commit, then read the diff

The review covers commits only: `HEAD` against the merge base with the base
branch (`origin/HEAD`, else `main`, else `master`; pass `--base <ref>` if the
branch was cut from something else). Commit first, then read the hunks:

```sh
git diff --find-renames $(git merge-base main HEAD) HEAD
```

## 2. Write `.stackdiff/plan.json`

```json
{
  "agent": "Claude Code",
  "chunks": [
    { "id": "write-batch", "title": "Queue frames in a WriteBatch",
      "summary": "Adds `WriteBatch` and `validate()`, with tests.\nNothing uses it yet.",
      "owns": [{ "path": "src/frames/batch.ts" }, { "path": "test/frames/batch.test.ts" }] },
    { "id": "writer-commits", "title": "Writer commits batches instead of flushing",
      "summary": "`write()` turns async and commits the queued batch.\nRelies on `WriteBatch` from write-batch.",
      "dependsOn": ["write-batch"],
      "owns": [{ "path": "src/frames/writer.ts", "new": ["1-3", "19-29"], "old": ["1-2", "16-26"] }] }
  ],
  "overview": {
    "headline": "How a frame write is committed",
    "paragraph": "The writer queues frames in a `WriteBatch` and commits it in one transaction.",
    "wiring": {
      "nodes": [
        { "id": "write", "kind": "chunk", "chunk": "writer-commits", "name": "FrameWriter.write()", "file": "writer.ts", "note": "Queues frames" },
        { "id": "tx", "kind": "outside", "name": "FrameStore.transaction()", "file": "types.ts", "note": "Existing store API" },
        { "id": "flush", "kind": "removed", "chunk": "writer-commits", "name": "flushNow()", "note": "Old direct write" }
      ],
      "edges": [{ "from": "write", "to": "tx", "label": "one batch" }, { "from": "write", "to": "flush", "label": "used to call" }]
    },
    "handoffs": [{ "symbol": "WriteBatch", "from": "write-batch", "to": ["writer-commits"], "note": "The unit later chunks pass around." }]
  }
}
```

- `chunks`, in review order. One chunk = one idea a reviewer can judge alone.
  A type and its only caller stay together.
- `id`: kebab-case, stable. Keep the same ids when you send a new plan, so
  the user's review marks and comments stay on them. `new-changes` is taken.
- `summary`: two lines, backticks for code. The second line names what the
  chunk relies on.
- `dependsOn`: ids of earlier chunks only.
- `owns`, per file, by its path at `HEAD` (a deleted file by its old path):
  - `{ "path": "a.ts" }`: every changed line of the file (also how you own a
    pure rename or a binary file).
  - `"new": ["12", "20-31"]`: added lines, numbered as in the file at `HEAD`
    (the `+` side of the hunk header).
  - `"old": ["4-6"]`: deleted lines, numbered as in the base file (the `-` side).
  - Ranges may include unchanged lines; only changed lines count.
- Every changed line belongs to exactly one chunk.
- `overview` is optional; leave it out for a small change. Node `kind` is
  `chunk` (code in this change), `outside` (existing code it plugs into) or
  `removed` (code it deletes). Edges and handoffs name node and chunk ids.

## 3. Open the review

```sh
stackdiff open --plan .stackdiff/plan.json --no-browser
```

- Exit 0: it prints the URL. Tell the user in one line that the review is
  ready, give the URL, and end your turn.
- Exit 2: the plan was refused and nothing changed. Stdout is JSON:
  `{"malformed": "..."}` (fix the JSON or the field it names), or
  `{"problems": [...]}`, each with a `_tag`: `Unowned` and `OwnedTwice` (with
  `path`, the `hunk` header and the `new`/`old` lines), `UnknownFile`,
  `EmptyChunk`, `DuplicateChunk`, `UnknownDependency`, `LaterDependency`,
  `UnknownChunk`, `UnknownNode`, `DuplicateNode`. Fix the plan and run it again.
- Exit 1 "the branch moved": you committed while it checked; run it again.

Drop `--no-browser` when the user sits at the same machine. Without `--plan`,
stackdiff shows one chunk per file.

After later commits stackdiff keeps your chunks; lines that fit none go to a
"New changes" chunk until you send an updated plan with the same command.

## What does not exist yet

Review sessions are not built: there is no `stackdiff wait`, `reply`,
`status` or `close`. Do not wait for a review. The user's comments stay on the
user's machine; the user gives feedback in the chat as usual.

## Other commands

- `stackdiff stop`: stop the review server for this worktree.
