// A message as one line of plain words, for the Memory popup's rows: Markdown marks out, a report's name without its id,
// cut at a word. For people only: the text agents get is never changed here. (⌘O's previews read the same way, from
// packages/core/src/search.ts, which an extension can't import.)
import type { MemoryMessage } from '@kothar/extension-api'
import { headOf } from './cut.ts'
import { isConversation, oneLine } from './tree.ts'

export const PREVIEW_CHARS = 300
// How much of a message is read for its preview: enough to fill it, however much of it is marks.
const READ_CHARS = 2_000
// Between two blocks (a heading and the words under it, two list items), so they don't read as one sentence.
const BLOCK_JOIN = ' · '

const LINE_LEAD = /^\s*(?:>\s?)*\s*(?:#{1,6}\s+|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?/
// A line of marks only: a code fence, a rule, the |---| row of a table.
const MARKUP_LINE = /^\s*(?:(?:```|~~~).*|([-*_])(?:\s*\1){2,}\s*|(?=[|: \t-]*\|)(?=[|: \t-]*-)[|: \t-]+)$/
// Code first, taken as it is, so what's in it isn't read as marks; then links, bold and strikes, italics.
const INLINE =
  /(?<ticks>`+)(?<code>[^\n]*?[^`\n])\k<ticks>(?!`)|!?\[(?<link>[^\]\n]*)\]\([^)\s]*(?:\s+"[^"\n]*")?\)|(?<![\w*~])(?<strong>\*\*|__|~~)(?=\S)(?<bold>[^\n]*?\S)\k<strong>(?![\w*~])|(?<![\w*])(?<em>[*_])(?=[^\s*_])(?<italic>[^\n]*?[^\s*_])\k<em>(?![\w*])/g

const inline = (text: string): string =>
  text.replace(INLINE, (...args) => {
    const { code, link, bold, italic } = args.at(-1) as Record<string, string | undefined>
    return code?.trim() ?? inline(link ?? bold ?? italic ?? '')
  })

// How the core opens a report (its reportText): the name is worth reading, the id isn't.
const REPORT = /(?:Report from subagent|Reply from the space|Message from the space) "([^"\n]*)" \([^)\n]*\)(?: to your message|, sent by its agent, not the user)?:\s*/g

/** Text with its Markdown marks out, on one line. */
export function plain(text: string): string {
  const lines = text.replace(REPORT, '$1: ').split('\n')
  let out = ''
  let apart = false
  for (const line of lines) {
    const lead = MARKUP_LINE.test(line) ? line : LINE_LEAD.exec(line)![0]
    const table = line.trimStart().startsWith('|')
    const words = oneLine(inline(line.slice(lead.length).replaceAll('|', table ? ' ' : '|')))
    // Its own block: a blank or marks-only line, a heading, quote, list item or table row.
    const own = !words || !!lead.trim() || table
    if (words) out += (out && ((apart || own) && !/[:·]$/.test(out) ? BLOCK_JOIN : ' ')) + words
    apart = own
  }
  return out
}

/** Text cut to at most maxChars with "…", between words where it has any near the end. */
export function clipWords(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = headOf(text, maxChars - 1)
  const space = text[head.length] === ' ' ? head.length : head.lastIndexOf(' ')
  return `${head.slice(0, space > maxChars * 0.8 ? space : head.length).replace(/[\s,;:·]+$/, '')}…`
}

/** A message as a row of the popup shows it: a tool call and its output as they are, anything else as plain words. */
export function previewOf({ kind, text }: Pick<MemoryMessage, 'kind' | 'text'>): string {
  const read = headOf(text, READ_CHARS)
  const words = isConversation(kind) ? plain(read) : oneLine(read)
  return read.length < text.length && words.length <= PREVIEW_CHARS ? `${words}…` : clipWords(words, PREVIEW_CHARS)
}

/** A line of the tree, already on one line, with its marks out: they can stand anywhere in it. */
export const plainLine = (text: string) => plain(text.replace(/(^|\s)(?:(?:```|~~~)\w*|#{2,6})(?=\s|$)/g, '$1'))
