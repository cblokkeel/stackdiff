import { registerCustomCSSVariableTheme } from "@pierre/diffs"

export const syntaxTheme = "stackdiff"

registerCustomCSSVariableTheme(syntaxTheme, {
  "foreground": "var(--color-ink)",
  "background": "var(--color-ground)",
  "token-keyword": "var(--color-syntax-keyword)",
  "token-string": "var(--color-syntax-string)",
  "token-string-expression": "var(--color-syntax-string)",
  "token-function": "var(--color-syntax-fn)",
  "token-comment": "var(--color-syntax-comment)",
  "token-constant": "var(--color-ink)",
  "token-parameter": "var(--color-ink)",
  "token-punctuation": "var(--color-ink)",
  "token-link": "var(--color-ink)",
  "token-inserted": "var(--color-add)",
  "token-deleted": "var(--color-del)",
  "token-changed": "var(--color-ink)"
})
