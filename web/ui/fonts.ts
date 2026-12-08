import geistMono from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2?url"
import geist from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url"

export const loadFonts = () => {
  document.fonts.add(new FontFace("Geist", `url(${geist})`, { weight: "100 900" }))
  document.fonts.add(new FontFace("Geist Mono", `url(${geistMono})`, { weight: "100 900" }))
}
