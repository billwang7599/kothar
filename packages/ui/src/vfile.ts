/**
 * Stands in for `vfile` in the build (vite.config.ts). unified wraps the text it parses in one of these; Kothar gives it
 * plain text and reads only the tree back, so the real one's paths, base names, reports and Node stand-ins (~5 KB of
 * what the window reads at launch) are never used. What the plugins here touch is kept: the text (remark-parse), and
 * messages, where rehype-katex notes a formula it couldn't draw.
 */
export class VFile {
  data = {}
  messages: unknown[] = []
  value: unknown
  constructor(value?: unknown) {
    this.value = value
  }
  message(reason: unknown) {
    this.messages.push(reason)
  }
  toString() {
    return String(this.value ?? '')
  }
}
