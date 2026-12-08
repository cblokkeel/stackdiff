import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import packageJson from "../../package.json" with { type: "json" }
import { hashText } from "../domain/hash"

export const hashOfFiles = (root: string, files: ReadonlyArray<string>) =>
  hashText(files.toSorted().map((file) => `${file}\n${readFileSync(join(root, file), "utf8")}`).join("\n"))

const repo = fileURLToPath(new URL("../..", import.meta.url))

const runningCode = () =>
  readdirSync(join(repo, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => join("src", file))
    .concat("package.json")

const fromSource = () => ({
  id: hashOfFiles(repo, runningCode()).slice(0, 12),
  script: [join(repo, "src", "cli", "main.ts")],
  webDirectory: join(repo, "dist", "web")
})

const compiled = (id: string) => ({
  id,
  script: [],
  webDirectory: "/$bunfs/root/web"
})

const bakedId = process.env.STACKDIFF_BUILD

const build = bakedId === undefined ? fromSource() : compiled(bakedId)

export const thisBuild = { ...build, version: `${packageJson.version}+${build.id}` }
