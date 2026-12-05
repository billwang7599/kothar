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
