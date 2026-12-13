export type Found =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Directory" }
  | { readonly _tag: "Symlink"; readonly to: string }
  | { readonly _tag: "Other" }

export type Install =
  | { readonly _tag: "Write" }
  | { readonly _tag: "Update" }
  | { readonly _tag: "Skip"; readonly reason: string }

export const installFor = (found: Found): Install => {
  switch (found._tag) {
    case "Missing":
      return { _tag: "Write" }
    case "Directory":
      return { _tag: "Update" }
    case "Symlink":
      return { _tag: "Skip", reason: `a symlink to ${found.to}, left alone` }
    case "Other":
      return { _tag: "Skip", reason: "not a folder, left alone" }
  }
}

export const shortPath = (home: string, path: string) =>
  path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path

export const installLine = (where: string, install: Install) => {
  switch (install._tag) {
    case "Write":
      return `written  ${where}`
    case "Update":
      return `updated  ${where}`
    case "Skip":
      return `skipped  ${where} (${install.reason})`
  }
}
