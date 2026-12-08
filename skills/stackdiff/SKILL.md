---
name: stackdiff
description: Hand a finished change to the user for local review with stackdiff. Open the review UI on the current branch so the user can read the diff in the browser, one chunk per file. Use when you finish a change over ~300 lines, when the user asks to review your work locally, or mentions stackdiff.
---

stackdiff shows the current branch's diff against its base in the browser, as
a stack of chunks: for now one chunk per file, in path order. The page follows
new commits by itself. It only reads git: never commit, branch or stage
anything for it.

If `stackdiff` is not found, tell the user to run `bun link` in the stackdiff
repo, then stop.

## Open the review

When your change is done and committed on the branch:

```sh
stackdiff open --no-browser
```

It starts the review server for this worktree (or reuses it) and prints the
URL. Drop `--no-browser` when the user sits at the same machine and wants the
page opened for them.

The diff covers commits only: `HEAD` against the merge base with the base
branch. Uncommitted changes do not show. The base is `origin/HEAD`, else
`main`, else `master`. If the branch was cut from something else, pass
`--base <ref>`.

Then tell the user in one line that the review is ready, and give the URL.
That is all: end your turn and let the user read.

## What does not exist yet

Review sessions and chunk plans are not built. There is no
`stackdiff open --plan`, `wait`, `reply`, `resolve`, `hunks` or `chat`. Do not
run them, do not write a chunk plan, and do not wait for a review. The user
can leave comments in stackdiff, but they stay on the user's machine and no
command hands them to you yet: the user gives feedback in the chat as usual.

## Other commands

- `stackdiff stop`: stop the review server for this worktree.
