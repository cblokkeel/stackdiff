const copiedFor = 1500

const resetTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>()

const showCopied = (button: HTMLButtonElement) => {
  clearTimeout(resetTimers.get(button))
  button.dataset.copied = ""
  button.setAttribute("aria-label", "Copied")
  const reset = setTimeout(() => {
    delete button.dataset.copied
    button.setAttribute("aria-label", "Copy install command")
  }, copiedFor)
  resetTimers.set(button, reset)
}

const selectText = (element: Element) => {
  const range = document.createRange()
  range.selectNodeContents(element)
  getSelection()?.removeAllRanges()
  getSelection()?.addRange(range)
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  const source = button.parentElement?.querySelector("[data-copy-source]")
  const command = source?.textContent
  if (!source || !command) continue
  button.addEventListener("click", () => {
    navigator.clipboard.writeText(command).then(
      () => showCopied(button),
      () => selectText(source)
    )
  })
}

const prefersMotion = matchMedia("(prefers-reduced-motion: no-preference)").matches

const numberInOrder = (elements: Iterable<Element>) => {
  let index = 0
  for (const element of elements) (element as HTMLElement).style.setProperty("--i", String(index++))
}

const settle = (element: Element) => {
  element.addEventListener(
    "transitionend",
    (event) => {
      if (event.target !== element) return
      element.removeAttribute("data-reveal")
      element.removeAttribute("data-shown")
    }
  )
}

if (prefersMotion && "IntersectionObserver" in window) {
  const revealed = [...document.querySelectorAll("[data-reveal]")]
  const terminal = document.querySelector(".term")
  const shot = document.querySelector(".shot")
  const headline = document.querySelector("h1")
  const groups = new Set([...document.querySelectorAll("[data-reveal=stagger]")].map((element) => element.parentElement))
  for (const group of groups) if (group) numberInOrder(group.querySelectorAll(":scope > [data-reveal=stagger]"))
  if (terminal) numberInOrder(terminal.querySelectorAll(".term-line"))
  document.documentElement.dataset.motion = ""

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.setAttribute("data-shown", "")
        if (entry.target.hasAttribute("data-reveal")) settle(entry.target)
        observer.unobserve(entry.target)
      }
    },
    { rootMargin: "0px 0px -5% 0px" }
  )
  for (const element of revealed) observer.observe(element)
  if (terminal) observer.observe(terminal)

  const headlineLanded = Promise.allSettled(
    headline?.getAnimations({ subtree: true }).map((animation) => animation.finished) ?? []
  )
  if (shot) headlineLanded.then(() => observer.observe(shot))
}
