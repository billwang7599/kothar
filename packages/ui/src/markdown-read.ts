import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math } from 'micromark-extension-math'

// What remark-parse, remark-gfm and remark-math do, called straight: they only hand these tables to the parser, but
// they bring unified (a plugin pipeline the window has one fixed run of) and a Markdown writer it never uses, ~24 kB of
// launch code. The tables are plain and stateless, and combining them is real work, so each is built once.
let gfmTables: [ReturnType<typeof gfm>, ReturnType<typeof gfmFromMarkdown>] | undefined
let mathTables: [ReturnType<typeof math>, ReturnType<typeof mathFromMarkdown>] | undefined

/** The parser's syntax and tree extensions: GFM (tables, task lists, strikethrough, autolinks, footnotes) and, when asked, $…$ and $$…$$. */
export function markdownExtensions(withMath: boolean) {
  const [syntax, tree] = (gfmTables ??= [gfm(), gfmFromMarkdown()])
  if (!withMath) return { extensions: [syntax], mdastExtensions: [tree] }
  const [mathSyntax, mathTree] = (mathTables ??= [math(), mathFromMarkdown()])
  return { extensions: [syntax, mathSyntax], mdastExtensions: [tree, mathTree] }
}

/** The text's Markdown tree, positions included. */
export const readMarkdown = (text: string, withMath: boolean) => fromMarkdown(text, markdownExtensions(withMath))
