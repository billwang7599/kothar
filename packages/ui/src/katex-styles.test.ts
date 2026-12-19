import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

test("KaTeX's styles stay out of the launch stylesheet", () => {
  expect(read('./styles.css')).not.toMatch(/@import\s+['"]katex/)
})

test("KaTeX's styles stay in the base layer, so styles.css's math rules win", () => {
  expect(read('./katex.css')).toMatch(/@import 'katex\/dist\/katex\.min\.css' layer\(base\);/)
})

test('every way into KaTeX brings its styles: the chat late load and the Notes editor', () => {
  expect(read('./katex-late.ts')).toMatch(/^import '\.\/katex\.css'/m)
  expect(read('./markdown-editor-view.tsx')).toMatch(/^import '\.\/katex\.css'/m)
  // The chat loads KaTeX only through katex-late.ts, never rehype-katex on its own.
  expect(read('./markdown.tsx')).toMatch(/import\('\.\/katex-late\.ts'\)/)
  expect(read('./markdown.tsx')).not.toMatch(/import\('rehype-katex'\)/)
})
