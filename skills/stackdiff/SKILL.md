---
name: stackdiff
description: Hand a finished change to the user for local review with stackdiff. Write a chunk plan for the change, open the review UI on the current branch, then wait for the user's comments and answer them with commits and replies until they approve. Use when you finish a change over ~300 lines, when the user asks to review your work locally, or mentions stackdiff.
---

stackdiff shows the current branch's diff against its base in the browser, as
an ordered stack of chunks. You chunk your own change with a plan; stackdiff
checks it and refuses a bad one, it never fixes it. It only reads git: never
commit, branch or stage anything for it.

If `stackdiff` is not found, tell the user to install it (the Install section
of the stackdiff README), then stop.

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
  the user's approvals and comments stay on them. `new-changes` is taken.
  Ids become branch names when the user ships (`{chunk}` in the branch name
  template, e.g. `LIN-482-write-batch`), so make them read well there: short,
  lowercase, the chunk's purpose in two or three dash-separated words
  (`write-batch`, `retry-commit`), not `chunk-1` or a sentence.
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

- Exit 0: it prints two lines, `session s_7f3a09c1 · 5 chunks · opened in stackdiff`
  and the URL. Tell the user in one line that the review is ready, give the
  URL, then go to step 4.
- Exit 2: the plan was refused and nothing changed. Stdout is JSON:
  `{"malformed": "..."}` (fix the JSON or the field it names), or
  `{"problems": [...]}`, each with a `_tag`: `Unowned` and `OwnedTwice` (with
  `path`, the `hunk` header or `null` for a whole file, and the `new`/`old`
  lines; `OwnedTwice` also lists the `chunks` that both own them), `UnknownFile`,
  `EmptyChunk`, `DuplicateChunk`, `UnknownDependency`, `LaterDependency`,
  `UnknownChunk`, `UnknownNode`, `DuplicateNode`. Fix the plan and run it again.
- Exit 1 "the branch moved": you committed while it checked; run it again.

Drop `--no-browser` when the user sits at the same machine. Without `--plan`
there is no session and stackdiff shows one chunk per file. If you passed
`--base` to `open`, pass the same `--base` to `wait`, `reply`, `chat`, `status`
and `close`.

## 4. Wait for the review, answer, repeat

```sh
stackdiff wait
```

It blocks until the user sends you something, prints one JSON event per line,
and exits. If your shell kills long commands, run it in the background, or pass
`--timeout` under your limit (`--timeout 9m`; default `30m`).

| Exit | Means | Do |
|---|---|---|
| 0 | events printed | handle each one, then run `stackdiff wait` again |
| 3 | timed out | run `stackdiff wait` again |
| 4 | the session ended | stop; tell the user in one line |

If the review server stops or restarts, `wait` starts it again and keeps
listening. The same event can come twice: skip an `id` you already handled.

```json
{"type":"review_comments","id":"…","session":"s_7f3a09c1","summary":"two nits","comments":[{"id":"c-8f2","chunk":"commit-draft","file":"src/frames/commit.ts","side":"new","lines":"53-55","body":"VersionConflict should carry frameId","code":["…"],"replies":[{"from":"agent","body":"…"},{"from":"you","body":"…"}]}]}
{"type":"comment","id":"…","session":"…","comment":{…same fields…}}
{"type":"answer","id":"…","session":"…","comment":"c-8f2","body":"Keep the named type"}
{"type":"chat","id":"…","session":"…","message":"m-41c","chunk":"commit-draft","body":"Why throw instead of rebasing?"}
{"type":"approved","id":"…","session":"…","head":"3e1a9f0…"}
{"type":"closed","id":"…","session":"…"}
```

- `side` `new`: `lines` are lines of `file` at `HEAD`; `old`: lines of the base
  file (a deleted line). `code` is the text there. `replies` is the thread so far.
- `review_comments` / `comment`: for each comment, fix it in a commit, then
  `stackdiff reply <id> --commit <sha> "<what you changed>"`. To disagree or
  explain without a change: `stackdiff reply <id> "<why>"`. To ask the user:
  `stackdiff reply <id> --question "<question>"`; the answer comes back as an
  `answer` event. `--commit` and `--question` don't go together.
- `answer`: finish that comment with the answer, as above.
- `chat`: the user asks you about a chunk (`chunk` is its id, or `null` for the
  Overview). It is a question, not a review comment: answer it with
  `stackdiff chat <message> "<answer>"`; the answer shows in that chunk's chat.
  Explain, don't change code unless they ask. Blank lines split paragraphs and
  backticks mark code. Exit 6: no such message; skip it.
- `approved`: the user approved every chunk at `head`, so the whole change is
  approved. It comes once and ends the session. Tell them in one line and stop.
  Do not push or open a PR unless they ask.
- `closed`: the user ended the session. Stop.
- `--commit` takes a commit of this branch (a short sha is fine); any other
  is refused with exit 1.
- `reply` exit 5: the comment is unknown or the user resolved it; skip it.
  Only the user resolves comments. Exit 4: the session ended; stop.
- Running the same `reply` or `chat` twice posts it once, so retry a failed one as is.
- A fix that adds lines no chunk owns lands in "New changes"; send an updated
  plan (same ids) with step 3 if they belong to a chunk.

Other session commands: `stackdiff status` prints the session, `HEAD` and counts
of open, sent and addressed comments as JSON. `stackdiff close` ends the
session when you have to stop before the user approves.

Exit codes of every command: 0 done, 2 plan refused, 3 wait timed out, 4 the
session ended, 5 unknown or resolved comment, 6 unknown chat message, 1 anything
else (the reason is on stderr).

## Other commands

- `stackdiff stop`: stop the review server for this worktree.
