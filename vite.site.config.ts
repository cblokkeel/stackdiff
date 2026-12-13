import { readFileSync } from "node:fs"
import { defineConfig, type Plugin } from "vite"

const serveInstallScript = (): Plugin => ({
  name: "install-script",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "install.sh", source: readFileSync("scripts/install.sh") })
  }
})

export default defineConfig({
  root: "site",
  build: { outDir: "../dist/site", emptyOutDir: true },
  plugins: [serveInstallScript()]
})
