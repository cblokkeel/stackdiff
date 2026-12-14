import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { BunFile } from "bun"
import { Effect, FileSystem } from "effect"
import packageJson from "../../package.json" with { type: "json" }
import { hashText } from "../domain/hash"

export const hashOfFiles = (root: string, files: ReadonlyArray<string>) =>
  hashText(files.toSorted().map((file) => `${file}\n${readFileSync(join(root, file), "utf8")}`).join("\n"))

const repo = fileURLToPath(new URL("../..", import.meta.url))

const builtPage = join("dist", "web", "index.html")

const runningCode = () =>
  readdirSync(join(repo, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => join("src", file))
    .concat("package.json", existsSync(join(repo, builtPage)) ? [builtPage] : [])

const skillFolder = "skills/stackdiff"

const filesUnder = (directory: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readDirectory(directory, { recursive: true }).pipe(
      Effect.flatMap(Effect.filter((file) => Effect.map(fs.stat(join(directory, file)), (info) => info.type === "File")))
    ))

const embeddedUnder = (directory: string) =>
  Effect.succeed(
    Bun.embeddedFiles
      .map((file) => (file as BunFile).name ?? "")
      .filter((name) => name.startsWith(`${directory}/`))
      .map((name) => name.slice(directory.length + 1))
  )

const fromSource = () => ({
  id: hashOfFiles(repo, runningCode()).slice(0, 12),
  script: [join(repo, "src", "cli", "main.ts")],
  webDirectory: join(repo, "dist", "web"),
  skillDirectory: join(repo, skillFolder),
  skillFiles: filesUnder(join(repo, skillFolder))
})

const compiled = (id: string) => ({
  id,
  script: [],
  webDirectory: "/$bunfs/root/web",
  skillDirectory: `/$bunfs/root/${skillFolder}`,
  skillFiles: embeddedUnder(skillFolder)
})

const bakedId = process.env.STACKDIFF_BUILD

const build = bakedId === undefined ? fromSource() : compiled(bakedId)

export const thisBuild = { ...build, version: `${packageJson.version}+${build.id}` }
