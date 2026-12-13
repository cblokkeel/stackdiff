const sensitiveExtensions = [".py", ".yaml", ".yml", ".mk", ".haml", ".pug", ".slim", ".coffee", ".sass", ".styl", ".md"]

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase()

export const whitespaceSensitive = (path: string) => {
  const name = nameOf(path)
  return name === "makefile" || sensitiveExtensions.some((extension) => name.endsWith(extension))
}
