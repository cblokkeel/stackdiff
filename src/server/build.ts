import { join } from "node:path"
import { fileURLToPath } from "node:url"

const repo = fileURLToPath(new URL("../..", import.meta.url))

const fromSource = {
  script: [join(repo, "src", "cli", "main.ts")],
  webDirectory: join(repo, "dist", "web")
}

const compiled = {
  script: [],
  webDirectory: "/$bunfs/root/web"
}

export const thisBuild = process.env.STACKDIFF_BUILD === undefined ? fromSource : compiled
