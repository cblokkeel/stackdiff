const server = Bun.spawn([process.execPath, "src/cli/main.ts", "serve", "--port", "4300", ...process.argv.slice(2)], {
  stdio: ["ignore", "inherit", "inherit"]
})
const vite = Bun.spawn([process.execPath, "--bun", "vite"], { stdio: ["inherit", "inherit", "inherit"] })

const stopBoth = () => {
  server.kill()
  vite.kill()
}

process.on("SIGINT", stopBoth)
process.on("SIGTERM", stopBoth)
Promise.race([server.exited, vite.exited]).then(stopBoth)
