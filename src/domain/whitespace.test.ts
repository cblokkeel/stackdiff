import { assert, describe, it } from "@effect/vitest"
import { whitespaceSensitive } from "./whitespace"

describe("whitespaceSensitive: files where a whitespace edit can change what the file means", () => {
  const cases: ReadonlyArray<readonly [string, boolean]> = [
    ["app/main.py", true],
    ["deploy/config.yaml", true],
    [".github/workflows/ci.yml", true],
    ["Makefile", true],
    ["tools/Makefile", true],
    ["tools/rules.mk", true],
    ["views/page.haml", true],
    ["views/page.pug", true],
    ["views/page.slim", true],
    ["src/old.coffee", true],
    ["styles/site.sass", true],
    ["styles/site.styl", true],
    ["README.md", true],
    ["docs/NOTES.MD", true],
    ["src/frames/writer.ts", false],
    ["styles/site.scss", false],
    ["src/app.pyc", false],
    ["Makefile.ts", false],
    ["src/yaml.ts", false]
  ]

  for (const [path, expected] of cases) {
    it(path, () => {
      assert.strictEqual(whitespaceSensitive(path), expected)
    })
  }
})
