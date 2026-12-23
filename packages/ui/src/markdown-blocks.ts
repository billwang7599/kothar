// A reply still streaming is drawn as it grows, every frame. Parsing all of it each time costs more the longer it gets,
// so draftBlocks cuts it where a blank line ends one block for good: the blocks before the cut never change again and
// are drawn once, and only the last one, still being typed, is parsed each frame.
//
// A cut must never change what the text means: the blocks parsed one by one must draw exactly what the whole text
// parsed at once draws. So a text is cut only after a blank line, outside code and math fences, and only where the next
// line starts a block of its own (not indented, so it can't continue a list item or indented code, and not a list
// item, which would join the list above). Texts whose meaning reaches across blank lines aren't cut at all: link
// reference and footnote definitions, and HTML blocks that run past blank lines (comments, <pre>, <script>…).

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const MATH_FENCE = /^ {0,3}\$\$/
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
/** Anything whose meaning reaches across a blank line, so the text isn't cut at all. */
const UNCUTTABLE = /^ {0,3}(?:\[[^\]\n]+\]:|<(?:!--|\?|![A-Za-z]|!\[CDATA\[|pre|script|style|textarea)(?:[\s>]|$))/im

/** The text cut into blocks that parse on their own exactly as they do within the whole; joined, they're the text. */
export function draftBlocks(text: string): string[] {
  if (UNCUTTABLE.test(text)) return [text]
  const blocks: string[] = []
  let start = 0
  let fence: { char: string; length: number } | undefined
  let math = false
  let blank = false
  let at = 0
  while (at < text.length) {
    const end = text.indexOf('\n', at)
    const lineEnd = end === -1 ? text.length : end
    const line = text.slice(at, lineEnd)
    if (fence) {
      const close = FENCE.exec(line)
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length && !line.slice(close[0].length).trim())
        fence = undefined
    } else if (math) {
      if (line.trimEnd().endsWith('$$')) math = false
    } else {
      const isBlank = !line.trim()
      // A cut before this line: it's the first after a blank line, and starts a block of its own.
      if (blank && !isBlank && at > start && !/^[ \t]/.test(line) && !LIST_ITEM.test(line)) {
        blocks.push(text.slice(start, at))
        start = at
      }
      blank = isBlank
      const open = FENCE.exec(line)
      // A backtick fence's info string has no backticks; otherwise it's inline code, not a fence.
      if (open && !(open[1]![0] === '`' && line.slice(open[0].length).includes('`')))
        fence = { char: open[1]![0]!, length: open[1]!.length }
      // $$ opens a display block unless the same line closes it ($$x$$).
      else if (MATH_FENCE.test(line)) math = line.trim() === '$$' || !/\$\$.*\$\$$/.test(line.trim())
    }
    if (end === -1) break
    at = end + 1
  }
  blocks.push(text.slice(start))
  return blocks
}

/**
 * A table still being typed, as the end of the last block, split so its finished rows can keep their parse while later
 * rows arrive (a table has no blank lines, so draftBlocks can't cut it). `head` is the text up to and with the table's
 * delimiter row (any lines before the table included), `rows` its finished body rows, each with its \n, and `partial`
 * the row still being typed ('' right after a \n). `header` and `delimiter` are the table's first two lines, so a row
 * can be parsed on its own under them: a body row's cells depend only on those two lines.
 *
 * Only the plain case is taken, and anything else is undefined (the block is then parsed whole, as before): the table's
 * lines start at column 0 with a pipe, so none of them can start or continue anything but a table row (a list item, a
 * quote, a paragraph); no line before the header starts with a pipe; the text ends inside the table, so nothing after it
 * can join it; and there are no definitions (UNCUTTABLE), which a row's links could point to. The caller checks that the
 * head really parses as text ending in that table.
 */
export type TableParts = { head: string; header: string; delimiter: string; rows: string[]; partial: string }
const DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*\r?$/

export function streamingTable(text: string): TableParts | undefined {
  if (!text.includes('|') || UNCUTTABLE.test(text)) return undefined
  let at = 0
  for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', at)) {
    if (text[at] === '|') {
      const next = text.indexOf('\n', end + 1)
      const delimiter = next === -1 ? '' : text.slice(end + 1, next)
      // The first line with a pipe at its start must be the header: one before it would be a row or text a table
      // might take in, which this doesn't try to tell apart.
      if (!delimiter.includes('|') || !DELIMITER_ROW.test(delimiter)) return undefined
      const body = text.slice(next + 1).split('\n')
      const partial = body.pop()!
      if (body.some((line) => line[0] !== '|') || (partial && partial[0] !== '|')) return undefined
      return { head: text.slice(0, next + 1), header: text.slice(at, end), delimiter, rows: body.map((line) => `${line}\n`), partial }
    }
    at = end + 1
  }
  return undefined
}

/**
 * The last block of a reply still streaming, without a mark it opened and hasn't closed yet: a trailing `**`, an
 * inline code tick, or a `*` / `_` that starts emphasis at a word. Without this the raw asterisks show until the
 * closing mark arrives, then snap to bold. The words after the mark still show, plain, and the mark comes back (as
 * bold, code…) once its closer arrives. Only the last paragraph is read, and nothing is touched in a block with a code
 * or math fence or indented code, where the marks are the text.
 */
export function withoutOpenMarks(block: string): string {
  if (/^ {0,3}(?:`{3,}|~{3,}|\$\$)|^(?: {4}|\t)/m.test(block)) return block
  // The last paragraph: after the block's last blank line.
  const blank = /\n[ \t]*\n(?![\s\S]*\n[ \t]*\n)/.exec(block)
  const cut = blank ? blank.index + blank[0].length : 0
  const head = block.slice(0, cut)
  let tail = block.slice(cut)
  // An inline code span still open: its opening ticks go (a run with no run of the same length after it).
  const ticks = [...tail.matchAll(/`+/g)]
  for (let i = 0; i < ticks.length; i++) {
    const run = ticks[i]!
    const closer = ticks.findIndex((t, j) => j > i && t[0].length === run[0].length)
    if (closer === -1) {
      tail = tail.slice(0, run.index) + tail.slice(run.index + run[0].length)
      break
    }
    i = closer
  }
  // Marks inside code spans aren't marks: they're masked while counting, keeping every index in place.
  const masked = () => tail.replace(/(`+)([\s\S]*?)\1/g, (span) => ' '.repeat(span.length))
  for (const mark of ['**', '__']) {
    const at = [...masked().matchAll(mark === '**' ? /\*\*/g : /__/g)].map((m) => m.index)
    if (at.length % 2 === 1) tail = tail.slice(0, at.at(-1)) + tail.slice(at.at(-1)! + 2)
  }
  // A single * or _ opening emphasis at the start of a word, with no closer after it.
  const text = masked()
  const opener = [...text.matchAll(/(?:^|[\s(])([*_])(?=[^\s*_])/g)].at(-1)
  if (opener) {
    const at = opener.index + opener[0].length - 1
    const char = opener[1]!
    const closed = new RegExp(`[^\\s${char === '*' ? '\\*' : '_'}]\\${char}(?![\\w])`).test(text.slice(at + 1))
    if (!closed) tail = tail.slice(0, at) + tail.slice(at + 1)
  }
  return head + tail
}

/**
 * A line still being typed that is only a block's mark so far: a heading's #s, a list's - or 1., a quote's >, a rule or
 * setext underline (---, ===), a fence's ticks. Drawn as it stands it's a paragraph that then turns into something else
 * (and a lone - under a paragraph makes that paragraph a heading for a moment), so it waits for its first word.
 */
const UNDECIDED_LINE = /^ {0,3}(?:#{1,6}|([-*+_=])\1*|\d{1,9}[.)]?|>|`{1,2}|~{1,2}|`{3,}[^`]*|~{3,}.*)[ \t]*$/

/**
 * The block still being typed, without what can't be drawn yet without changing shape when the next characters come:
 * a last line that is only a block's mark (UNDECIDED_LINE), and a code fence until it's known whether it holds one line
 * or more, since a one-line block is drawn compact and a longer one under its language's line. A fence shows once it
 * closes, or once its second line has begun; until then its words wait, so nothing moves when the block takes its shape.
 * The fence's closing ticks still being typed wait too: drawn, they'd be a line of code that then vanished.
 */
export function withoutUndecided(block: string): string {
  let fence: { char: string; length: number; at: number; body: number } | undefined
  let at = 0
  for (let end = block.indexOf('\n'); end !== -1; end = block.indexOf('\n', at)) {
    const line = block.slice(at, end)
    if (fence) {
      const close = FENCE.exec(line)
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length && !line.slice(close[0].length).trim()) fence = undefined
    } else {
      const open = FENCE.exec(line)
      if (open && !(open[1]![0] === '`' && line.slice(open[0].length).includes('`')))
        fence = { char: open[1]![0]!, length: open[1]!.length, at, body: end + 1 }
    }
    at = end + 1
  }
  const partial = block.slice(at)
  if (!fence) return partial && UNDECIDED_LINE.test(partial) ? block.slice(0, at) : block
  const closing = new RegExp(`^ {0,3}\\${fence.char}*[ \\t]*$`).test(partial)
  const kept = closing ? block.slice(0, at) : block
  const lines = block.slice(fence.body, at).split('\n').length - 1
  return lines >= 2 || (lines >= 1 && kept.length > at) ? kept : block.slice(0, fence.at)
}
