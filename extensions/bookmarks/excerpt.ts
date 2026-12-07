// A bookmark's words: an excerpt of its message as plain text, so two bookmarks can be told apart even when the
// messages open the same way. Markdown goes (marks, headings' #, links shown as their text, code blocks dropped), and
// a first line that says nothing is skipped: one many messages in the chat open with (such as a fixed greeting), or a
// few words with no punctuation when more text follows. Pure and deterministic; the list derives it as it draws.

/** How long a bookmark's excerpt gets, about two lines of the sidebar, cut at a word with …. */
export const EXCERPT_MAX_CHARS = 90

type Line = { text: string; heading: boolean }

/** Markdown marks out of one line: links and images as their text, inline code as its words, emphasis and HTML gone. */
function plain(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>\n]+>/g, ' ')
    .replace(/`+/g, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/(^|[\s(])[*_]+(?=\S)/g, '$1')
    .replace(/(\S)[*_]+(?=$|[\s).,;:!?])/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The message's lines with words in them, as plain text, code blocks and rules dropped. */
export function plainLines(text: string): Line[] {
  const lines: Line[] = []
  let fenced = false
  for (const raw of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*([-*_]\s*){3,}$/.test(raw) || /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(raw)) continue
    const heading = /^\s*#{1,6}\s/.test(raw)
    const stripped = raw.replace(/^\s*(?:>\s*)+/, '').replace(/^\s*#{1,6}\s+/, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    const words = plain(stripped)
    if (words) lines.push({ text: words, heading })
  }
  return lines
}

/** A message's first line with words, as plain text ('' for none). */
export const openingOf = (text: string) => plainLines(text)[0]?.text ?? ''

/** The opening lines at least two of these messages share while more text follows them, such as a fixed greeting. */
export function sharedOpenings(texts: Iterable<string>): Set<string> {
  const counts = new Map<string, number>()
  for (const text of texts) {
    const lines = plainLines(text)
    if (lines.length < 2) continue
    const key = lines[0]!.text.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return new Set([...counts].filter(([, n]) => n >= 2).map(([key]) => key))
}

// A few words, no punctuation, not a heading: a sign-off or name rather than what the message is about.
const saysNothing = (line: Line) => !line.heading && line.text.split(' ').length <= 3 && !/[.!?,:;…—–]/.test(line.text)

/** Cuts text to max characters at a word, with …. */
export function clamp(text: string, max = EXCERPT_MAX_CHARS): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '')}…`
}

/**
 * A message's excerpt: its plain text, a first line that says nothing skipped while more follows, cut at a word.
 * shared holds the chat's common opening lines (sharedOpenings), lower-cased.
 */
export function excerptOf(text: string, shared: ReadonlySet<string> = new Set(), max = EXCERPT_MAX_CHARS): string {
  const lines = plainLines(text)
  const first = lines[0]
  if (first && lines.length > 1 && (shared.has(first.text.toLowerCase()) || saysNothing(first))) lines.shift()
  return clamp(lines.map((l) => l.text).join(' '), max)
}

/** How long a row's one-line label gets before it's cut at a word (the list cuts it again if the row is narrower). */
export const TITLE_MAX_CHARS = 80

type Message = { entry: number; kind: 'user' | 'talk' | 'work'; text: string }

/**
 * The user message an agent reply answered: the nearest message before it, if that's the user's. A reply woken by a
 * subagent's report (or with nothing before it) answered no one; so does anything but a reply. messageAt reads the
 * chat's log by entry; at most `limit` entries are looked through.
 */
export function askedOf<M extends Message>(message: M, messageAt: (entry: number) => M | undefined, limit = 2000): M | undefined {
  if (message.kind !== 'talk') return undefined
  for (let entry = message.entry - 1; entry >= 0 && entry >= message.entry - limit; entry--) {
    const before = messageAt(entry)
    if (before && before.kind !== 'talk') return before.kind === 'user' ? before : undefined
  }
  return undefined
}

/**
 * Each bookmark's one-line label, in the order the list shows them. A row says what was asked: a reply by the user
 * message it answered, a user message by itself. Once a row above already says that message, a reply says its own
 * first words instead, so rows from one turn stay apart; so does a reply that answered no one, and a report. A row the
 * user named (label) says its name instead.
 */
export function labelsOf(rows: { message: Message; asked?: Message; label?: string }[], shared: ReadonlySet<string> = new Set()): string[] {
  const said = new Set<number>()
  return rows.map(({ message, asked, label: own }) => {
    // A name the user gave it wins, and leaves the question it answers for the rows below to say.
    if (own?.trim()) return own.trim()
    const question = message.kind === 'user' ? message : asked
    const label = question && !said.has(question.entry) ? excerptOf(question.text, shared, TITLE_MAX_CHARS) : excerptOf(message.text, shared, TITLE_MAX_CHARS)
    if (question) said.add(question.entry)
    return label || 'A message with no text'
  })
}

/**
 * What each row would say without a name of its own, the words clearing its name brings back (and its field's
 * placeholder): an unnamed row's label, and for a named row, labelsOf with only its name taken away.
 */
export function autoLabelsOf(rows: { message: Message; asked?: Message; label?: string }[], shared: ReadonlySet<string> = new Set()): string[] {
  const labels = labelsOf(rows, shared)
  return rows.map((row, i) => (row.label?.trim() ? labelsOf(rows.slice(0, i + 1).map((r, j) => (j === i ? { message: r.message, asked: r.asked } : r)), shared)[i]! : labels[i]!))
}
