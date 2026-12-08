import { Added, Deleted, type Diff, type FileDiff, type Hunk, type Line, Modified, Renamed } from "../../domain/diff"
import { FilePath } from "../../domain/ids"

type FileDraft = {
  headerPaths: { from: string; to: string } | undefined
  from: string | undefined
  to: string | undefined
  kind: "added" | "deleted" | "modified" | "renamed"
  similarity: number
  hunks: Array<Hunk>
}

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/
const gitHeader = /^diff --git a\/(.+) b\/(.+)$/

const pathAfterPrefix = (line: string, prefix: string) => {
  const path = line.slice(prefix.length)
  if (path === "/dev/null") return undefined
  return path.replace(/^[ab]\//, "")
}

const toFileDiff = (draft: FileDraft): FileDiff => {
  const to = FilePath.make(draft.to ?? draft.headerPaths?.to ?? "")
  const from = FilePath.make(draft.from ?? draft.headerPaths?.from ?? to)
  const hunks = draft.hunks
  switch (draft.kind) {
    case "added":
      return Added.make({ path: to, hunks })
    case "deleted":
      return Deleted.make({ path: from, hunks })
    case "renamed":
      return Renamed.make({ from, path: to, similarity: draft.similarity, hunks })
    case "modified":
      return Modified.make({ path: to, hunks })
  }
}

export const parseDiff = (output: string): Diff => {
  const files: Array<FileDiff> = []
  let file: FileDraft | undefined
  let lines: Array<Line> = []
  let oldLeft = 0
  let newLeft = 0

  const closeFile = () => {
    if (file) files.push(toFileDiff(file))
    file = undefined
  }

  for (const line of output.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      const marker = line[0]
      const text = line.slice(1)
      if (marker === " ") {
        lines.push({ kind: "context", text })
        oldLeft--
        newLeft--
        continue
      }
      if (marker === "-") {
        lines.push({ kind: "del", text })
        oldLeft--
        continue
      }
      if (marker === "+") {
        lines.push({ kind: "add", text })
        newLeft--
        continue
      }
      if (marker === "\\") continue
    }

    if (line.startsWith("diff --git ")) {
      closeFile()
      const paths = gitHeader.exec(line)
      file = {
        headerPaths: paths?.[1] && paths[2] ? { from: paths[1], to: paths[2] } : undefined,
        from: undefined,
        to: undefined,
        kind: "modified",
        similarity: 100,
        hunks: []
      }
      continue
    }
    if (!file) continue

    const header = hunkHeader.exec(line)
    if (header) {
      oldLeft = header[2] === undefined ? 1 : Number(header[2])
      newLeft = header[4] === undefined ? 1 : Number(header[4])
      lines = []
      file.hunks.push({
        oldStart: Number(header[1]),
        oldLines: oldLeft,
        newStart: Number(header[3]),
        newLines: newLeft,
        section: header[5] ?? "",
        lines
      })
      continue
    }

    if (line.startsWith("new file mode")) file.kind = "added"
    else if (line.startsWith("deleted file mode")) file.kind = "deleted"
    else if (line.startsWith("rename from ")) {
      file.kind = "renamed"
      file.from = line.slice("rename from ".length)
    } else if (line.startsWith("rename to ")) file.to = line.slice("rename to ".length)
    else if (line.startsWith("similarity index ")) file.similarity = Number.parseInt(line.slice("similarity index ".length), 10)
    else if (line.startsWith("--- ")) file.from = pathAfterPrefix(line, "--- ") ?? file.from
    else if (line.startsWith("+++ ")) file.to = pathAfterPrefix(line, "+++ ") ?? file.to
  }

  closeFile()
  return { files }
}
