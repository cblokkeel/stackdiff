import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { hashText } from "../src/domain/hash"
import { hashOfFiles, thisBuild } from "../src/server/build"

const targets = ["bun-darwin-arm64", "bun-darwin-x64", "bun-linux-x64", "bun-linux-arm64"]

if (Bun.semver.order(Bun.version, "1.3.0") < 0) {
  console.error(`bun build --compile needs Bun 1.3 or later; this is Bun ${Bun.version}`)
  process.exit(1)
}

const requested = process.argv.slice(2)
const unknown = requested.filter((target) => !targets.includes(target))
if (unknown.length > 0) {
  console.error(`unknown target ${unknown.join(", ")}; pick from ${targets.join(", ")}`)
  process.exit(1)
}

const webFiles = readdirSync("dist/web", { recursive: true, encoding: "utf8" })
  .filter((file) => statSync(join("dist/web", file)).isFile())
  .sort()

const buildId = hashText(thisBuild.id + hashOfFiles("dist/web", webFiles)).slice(0, 12)

const embedWeb = webFiles.map((file) => `import ${JSON.stringify(`./web/${file}`)} with { type: "file" }`)
writeFileSync("dist/entry.ts", [...embedWeb, `import "../src/cli/main.ts"`, ""].join("\n"))
mkdirSync("dist/bin", { recursive: true })

for (const target of requested.length > 0 ? requested : targets) {
  const outfile = `dist/bin/stackdiff-${target.replace("bun-", "")}`
  const build = Bun.spawnSync([
    process.execPath,
    "build",
    "--compile",
    `--target=${target}`,
    "--asset-naming=[dir]/[name].[ext]",
    "--define",
    `process.env.STACKDIFF_BUILD=${JSON.stringify(buildId)}`,
    "dist/entry.ts",
    "--outfile",
    outfile
  ], { stdio: ["ignore", "inherit", "inherit"] })
  if (build.exitCode !== 0) process.exit(build.exitCode)
}
