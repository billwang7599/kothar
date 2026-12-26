import { isRecord } from '../util.ts'

type Toml = Record<string, unknown>

// A TOML document's tables, keys and values: strings (basic and literal, single line), numbers, booleans, arrays
// (across lines too) and inline tables. Enough for Codex's config; a line it can't read is skipped, not fatal.
export function parseToml(text: string): Toml {
  const root: Toml = {}
  let table = root
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    let line = stripComment(lines[i]!).trim()
    if (!line) continue
    const header = /^\[\s*([^[\]]+?)\s*\]$/.exec(line)
    if (header) {
      table = root
      for (const key of keyPath(header[1]!)) {
        if (!isRecord(table[key])) table[key] = {}
        table = table[key] as Toml
      }
      continue
    }
    if (line.startsWith('[[')) {
      table = {}
      continue
    }
    // An array or inline table left open runs on to later lines.
    while (unbalanced(line) && i + 1 < lines.length) line += ' ' + stripComment(lines[++i]!).trim()
    const eq = equalsAt(line)
    if (eq < 0) continue
    const path = keyPath(line.slice(0, eq))
    const parsed = valueOf(line.slice(eq + 1).trim())
    if (!path.length || !parsed) continue
    let at = table
    for (const key of path.slice(0, -1)) {
      if (!isRecord(at[key])) at[key] = {}
      at = at[key] as Toml
    }
    at[path.at(-1)!] = parsed.value
  }
  return root
}

// Where quotes are open or closed as a line is read, calling see for each character outside quotes.
const scan = (text: string, see: (char: string, at: number) => boolean | void) => {
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      if (quote === '"' && c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (see(c, i)) return i
  }
  return -1
}

const stripComment = (line: string) => {
  const at = scan(line, (c) => c === '#')
  return at < 0 ? line : line.slice(0, at)
}
const equalsAt = (line: string) => scan(line, (c) => c === '=')
const unbalanced = (line: string) => {
  let depth = 0
  scan(line, (c) => {
    if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth--
  })
  return depth > 0
}

const keyPath = (text: string) => {
  const keys: string[] = []
  let rest = text.trim()
  while (rest) {
    const quoted = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(rest)
    const bare = /^[A-Za-z0-9_-]+/.exec(rest)
    if (quoted) {
      keys.push(quoted[1] !== undefined ? unescape(quoted[1]) : quoted[2]!)
      rest = rest.slice(quoted[0].length).trim()
    } else if (bare) {
      keys.push(bare[0])
      rest = rest.slice(bare[0].length).trim()
    } else return []
    if (rest.startsWith('.')) rest = rest.slice(1).trim()
    else if (rest) return []
  }
  return keys
}

const unescape = (text: string) => {
  try {
    return JSON.parse(`"${text.replace(/\\U([0-9a-fA-F]{8})/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)).replace(/[\\"]/g, '\\$&'))}"`) as string
  } catch {
    return text
  }
}

// One value at the start of text, and what's left after it.
function valueOf(text: string): { value: unknown; rest: string } | undefined {
  const basic = /^"((?:[^"\\]|\\.)*)"/.exec(text)
  if (basic) return { value: unescape(basic[1]!), rest: text.slice(basic[0].length) }
  const literal = /^'([^']*)'/.exec(text)
  if (literal) return { value: literal[1], rest: text.slice(literal[0].length) }
  const word = /^(true|false|[+-]?[0-9][0-9_.eE+-]*)/.exec(text)
  if (word) return { value: word[1] === 'true' ? true : word[1] === 'false' ? false : Number(word[1]!.replace(/_/g, '')), rest: text.slice(word[0].length) }
  if (text.startsWith('[')) {
    const items: unknown[] = []
    let rest = text.slice(1).trim()
    while (rest && !rest.startsWith(']')) {
      const item = valueOf(rest)
      if (!item) return undefined
      items.push(item.value)
      rest = item.rest.trim()
      if (rest.startsWith(',')) rest = rest.slice(1).trim()
    }
    return rest.startsWith(']') ? { value: items, rest: rest.slice(1) } : undefined
  }
  if (text.startsWith('{')) {
    const table: Toml = {}
    let rest = text.slice(1).trim()
    while (rest && !rest.startsWith('}')) {
      const eq = equalsAt(rest)
      if (eq < 0) return undefined
      const path = keyPath(rest.slice(0, eq))
      const item = valueOf(rest.slice(eq + 1).trim())
      if (!path.length || !item) return undefined
      table[path.join('.')] = item.value
      rest = item.rest.trim()
      if (rest.startsWith(',')) rest = rest.slice(1).trim()
    }
    return rest.startsWith('}') ? { value: table, rest: rest.slice(1) } : undefined
  }
  return undefined
}
