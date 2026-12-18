import type { Highlighter } from './highlight.ts'

/**
 * CodeMirror's older stream modes (`@codemirror/legacy-modes`) are plain objects; this runs one line by line with a
 * small copy of CodeMirror's StringStream, so none of CodeMirror's editor comes with them. Used by highlight.ts (shell,
 * diff, TOML, Swift) and highlight-more.ts (SQL), both loaded late.
 */

/** What a stream mode calls on the line it reads (CodeMirror's StringStream, as much of it as the modes here use). */
export class LineStream {
  pos = 0
  start = 0
  readonly string: string
  constructor(string: string) {
    this.string = string
  }
  eol() {
    return this.pos >= this.string.length
  }
  sol() {
    return this.pos === 0
  }
  peek() {
    return this.string.charAt(this.pos) || undefined
  }
  next() {
    if (this.pos < this.string.length) return this.string.charAt(this.pos++)
    return undefined
  }
  eat(match: string | RegExp | ((ch: string) => boolean)) {
    const ch = this.string.charAt(this.pos)
    const ok = typeof match === 'string' ? ch === match : !!ch && (match instanceof RegExp ? match.test(ch) : match(ch))
    if (!ok) return undefined
    this.pos++
    return ch
  }
  eatWhile(match: string | RegExp | ((ch: string) => boolean)) {
    const from = this.pos
    while (this.eat(match)) {
      /* eats */
    }
    return this.pos > from
  }
  eatSpace() {
    const from = this.pos
    while (/[\s ]/.test(this.string.charAt(this.pos))) this.pos++
    return this.pos > from
  }
  skipToEnd() {
    this.pos = this.string.length
  }
  skipTo(ch: string) {
    const found = this.string.indexOf(ch, this.pos)
    if (found < 0) return undefined
    this.pos = found
    return true
  }
  backUp(n: number) {
    this.pos -= n
  }
  column() {
    return columnOf(this.string, this.start)
  }
  indentation() {
    return columnOf(this.string, this.string.search(/\S|$/))
  }
  match(pattern: string | RegExp, consume = true, caseInsensitive = false) {
    if (typeof pattern === 'string') {
      const cased = (s: string) => (caseInsensitive ? s.toLowerCase() : s)
      if (cased(this.string.substr(this.pos, pattern.length)) !== cased(pattern)) return null
      if (consume) this.pos += pattern.length
      return true
    }
    const found = this.string.slice(this.pos).match(pattern)
    if (!found || found.index! > 0) return null
    if (consume) this.pos += found[0].length
    return found
  }
  current() {
    return this.string.slice(this.start, this.pos)
  }
  lookAhead() {
    return undefined
  }
}

const TAB = 4
const columnOf = (line: string, to: number) => {
  let column = 0
  for (let i = 0; i < to; i++) column = line[i] === '\t' ? column + TAB - (column % TAB) : column + 1
  return column
}

// A stream mode's style names, as CodeMirror's own table reads them, in classHighlighter's tok-* classes (styles.css).
const STYLES: Record<string, string> = {
  comment: 'tok-comment',
  string: 'tok-string',
  'string-2': 'tok-string2',
  number: 'tok-number',
  atom: 'tok-atom',
  bool: 'tok-bool',
  keyword: 'tok-keyword',
  def: 'tok-variableName tok-definition',
  variable: 'tok-variableName',
  'variable-2': 'tok-variableName',
  'variable-3': 'tok-typeName',
  builtin: 'tok-variableName',
  type: 'tok-typeName',
  operator: 'tok-operator',
  meta: 'tok-meta',
  qualifier: 'tok-meta',
  property: 'tok-propertyName',
  attribute: 'tok-propertyName',
  tag: 'tok-tagName',
  bracket: 'tok-punctuation',
  punctuation: 'tok-punctuation',
  header: 'tok-heading',
  heading: 'tok-heading',
  link: 'tok-link',
  inserted: 'tok-inserted',
  positive: 'tok-inserted',
  deleted: 'tok-deleted',
  negative: 'tok-deleted',
  error: 'tok-invalid',
}

const classOf = (style: string) =>
  style
    .split(' ')
    .map((name) => STYLES[name])
    .filter(Boolean)
    .join(' ')

// The modes are typed against CodeMirror's StringStream, which LineStream copies only in part: `never` takes them.
type StreamMode<State> = {
  startState?: (indentUnit: number) => State
  token: (stream: never, state: State) => string | null
  blankLine?: (state: State, indentUnit: number) => void
}

/** Runs a stream mode over the text line by line, calling emit for each styled token, in order. */
export function streamHighlighter<State>(mode: StreamMode<State>): Highlighter {
  return (text, emit) => {
    const state = mode.startState ? mode.startState(2) : (true as State)
    let offset = 0
    for (const line of text.split('\n')) {
      if (!line.trim()) mode.blankLine?.(state, 2)
      const stream = new LineStream(line)
      while (!stream.eol()) {
        stream.start = stream.pos
        const style = mode.token(stream as never, state)
        // A mode that read nothing would loop for ever: step past one character, as CodeMirror does in the end.
        if (stream.pos <= stream.start) stream.pos = stream.start + 1
        const className = style ? classOf(style) : ''
        if (className) emit(offset + stream.start, offset + stream.pos, className)
      }
      offset += line.length + 1
    }
  }
}
