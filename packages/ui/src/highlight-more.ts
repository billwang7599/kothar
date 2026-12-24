import { classHighlighter, highlightTree } from '@lezer/highlight'
import type { Parser } from '@lezer/common'
import { parser as cpp } from '@lezer/cpp'
import { parser as java } from '@lezer/java'
import { parser as markdown } from '@lezer/markdown'
import { parser as rust } from '@lezer/rust'
import { standardSQL } from '@codemirror/legacy-modes/mode/sql'
import { MORE, type Highlighter } from './highlight.ts'
import { streamHighlighter } from './highlight-stream.ts'

/**
 * The languages past highlight.ts's set whose parsers are big (MORE_LANGUAGES in code-colours.ts: Rust, C/C++, Java,
 * Markdown and SQL, about 280 kB together), in a late file of their own that's fetched only when a code block or file in
 * one of them first needs colours, so the window's idle fetch stays small.
 */

const lezer = (parser: Parser): Highlighter => (text, emit) => highlightTree(parser.parse(text), classHighlighter, emit)

const c = lezer(cpp)
const rs = lezer(rust)
const md = lezer(markdown)

Object.assign(MORE, {
  rust: rs,
  rs,
  c,
  h: c,
  cpp: c,
  'c++': c,
  cc: c,
  cxx: c,
  hpp: c,
  hh: c,
  hxx: c,
  java: lezer(java),
  sql: streamHighlighter(standardSQL),
  markdown: md,
  md,
} satisfies Record<string, Highlighter>)

/** What code-colours.ts loads late, when a language here is first wanted. */
export const loaded = true
