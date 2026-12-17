// Reading a model's JSON reply when the model got the quoting wrong. Summaries of chats about code often hold double
// quotes the model forgot to escape ({"text":"test ["abc","ab"] expects ""."}), which strict JSON.parse rejects.

const WS = /\s/

const skipWs = (s: string, i: number) => {
  while (i < s.length && WS.test(s[i]!)) i++
  return i
}

// The index of the quote that would end a string opened before `from`, ignoring escapes; -1 when there is none.
const nextQuote = (s: string, from: number) => {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\') i++
    else if (s[i] === '"') return i
  }
  return -1
}

// Whether a quote just before index i can end a string: what follows has to read as JSON going on (a colon after a
// key, a comma and the next value, closing brackets, or the end). Anything else means the quote is part of the text.
function endsString(s: string, i: number, depth = 0): boolean {
  i = skipWs(s, i)
  if (i >= s.length) return true
  if (s[i] === ':') {
    i = skipWs(s, i + 1)
    return i < s.length && /["{[\d\-tfn]/.test(s[i]!)
  }
  if (s[i] === '}' || s[i] === ']') {
    while (i < s.length && (s[i] === '}' || s[i] === ']' || WS.test(s[i]!))) i++
    if (i >= s.length) return true
    return s[i] === ',' && endsString(s, i, depth)
  }
  if (s[i] !== ',') return false
  i = skipWs(s, i + 1)
  if (i >= s.length) return false
  if (s[i] !== '"') return /[{[\d\-tfn]/.test(s[i]!)
  // A comma and a string: that string must itself end where JSON goes on. Bounded, so a quote-heavy text stays cheap.
  if (depth > 8) return false
  const close = nextQuote(s, i + 1)
  return close >= 0 && endsString(s, close + 1, depth + 1)
}

/** The JSON text with every double quote inside a string that doesn't end it escaped. */
export function escapeStrayQuotes(s: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (inString && c === '\\') {
      out += c + (s[i + 1] ?? '')
      i++
      continue
    }
    if (c !== '"') {
      // A raw newline or tab inside a string is invalid JSON too; keep it as an escape.
      out += inString && c === '\n' ? '\\n' : inString && c === '\t' ? '\\t' : c
      continue
    }
    if (!inString) inString = true
    else if (endsString(s, i + 1)) inString = false
    else {
      out += '\\"'
      continue
    }
    out += c
  }
  return out
}

/** The first {…} object in a reply: as given, else with stray quotes escaped; undefined when neither parses. */
export function parseLooseJson(reply: string): Record<string, unknown> | undefined {
  const start = reply.indexOf('{')
  if (start < 0) return undefined
  const body = reply.slice(start, reply.lastIndexOf('}') + 1)
  for (const text of [body, escapeStrayQuotes(body)]) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      // Try the repaired text next.
    }
  }
  return undefined
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Summaries read one by one from a reply that won't parse as a whole: for each key that was sent, the text after its
 * {"key":"…","text":" up to the quote that closes the entry. Entries that can't be found are left out.
 */
export function scanSummaries(reply: string, keys: readonly string[]): Map<string, string> {
  const found = new Map<string, string>()
  for (const key of keys) {
    const head = new RegExp(`"key"\\s*:\\s*"${escapeRegExp(key)}"\\s*,\\s*"text"\\s*:\\s*"`).exec(reply)
    if (!head) continue
    const from = head.index + head[0].length
    const end = /"\s*\}\s*(?:,\s*\{|\]|$)/.exec(reply.slice(from))
    if (!end) continue
    const raw = reply.slice(from, from + end.index)
    let text: string
    try {
      text = JSON.parse(`"${escapeStrayQuotes(`"${raw}"`).slice(1, -1)}"`) as string
    } catch {
      text = raw.replace(/\\"/g, '"')
    }
    if (text.trim()) found.set(key, text)
  }
  return found
}
