// What counts as a key, and masking one: for what the extension shows, records (with store.ts masked, which hides the
// saved secrets themselves) or shares. Imports nothing, so any module can use it.

// An environment variable or header that holds a secret by its name.
export const secretName = (name: string) => /key|token|secret|password|passwd|credential|auth|cookie|session|pat$/i.test(name)

// A server's command line or address as shown, each argument's password, key or token masked: a URL's user or
// password, a secret-named value (?api_key=…, --token=…), a flag's value (--api-key abc), a secret header
// (--header Authorization: Bearer abc) and well-known token shapes. A copy of the core's (packages/core/src/setup-detect.ts
// maskedParts, which the app's Import from your setup uses), since an extension can't import the core; both run the same
// table of cases (packages/core/src/masked-line-cases.ts). Only string scans and anchored, linear patterns: a very long
// argument stays fast. A secret inside a URL's path (https://host/<token>/mcp) can't be told from a path, so it shows.
// Also shown, as they can't be told apart: a flag's value starting with - (--password -x), and user:digits/…@host,
// which reads as host:port. An argument with spaces in it (sh -c "…") is masked word by word, like a line.
export const MASK = '•••'
const SECRET_WORD = /key|token|secret|password|passwd|pwd|auth|credential/i
// A header whose value is a secret: Authorization, Cookie, X-API-Key, ….
const SECRET_HEADER = /key|token|secret|password|passwd|credential|auth|cookie|session/i
// An auth scheme ahead of the secret, kept readable: Bearer abc → Bearer •••.
const SCHEME = /^(?:bearer|basic|token|bot|digest)$/i
// A stand-in for a value, not the value: ${AUTH_HEADER}, $TOKEN, <your-token>, {{key}}.
const standIn = (value: string) => /^\$\{[^}]*\}$|^\$[A-Za-z_]\w*$|^<[^>]*>$|^\{\{[^}]*\}\}$/.test(value)
// Well-known token shapes: how one starts, and what must follow for it to be masked wherever it is. The ones whose start
// is also how ordinary names start (npm_config_registry, hf_transfer, pk_users) need a long unbroken run after it.
const TOKENS: [start: string, rest: string][] = [
  ['(?:gh[pousr]_|github_pat_|sk-|[spr]k_live_|xox[abprs]-|glpat-|AKIA|AIza)', '[\\w-]{6,}'],
  ['ya29\\.', '[\\w.-]{6,}'],
  ['(?:npm_|hf_|lin_api_)', '[A-Za-z0-9]{20,}'],
  ['[spr]k_', '(?:[A-Za-z0-9]+_)?[A-Za-z0-9]{20,}'],
]
const TOKEN_SHAPE = new RegExp(`\\b(?:${TOKENS.map(([start, rest]) => start + rest).join('|')})`, 'g')
const TOKEN_START = new RegExp(`^(?:${TOKENS.map(([start]) => start).join('|')})`)

// A secret value masked: a stand-in stays, and so does an auth scheme ahead of it.
function hidden(value: string) {
  const text = value.trim()
  if (!text || standIn(text)) return value
  const space = text.search(/\s/)
  if (space > 0 && SCHEME.test(text.slice(0, space))) {
    const rest = text.slice(space).trim()
    return `${text.slice(0, space)} ${standIn(rest) ? rest : MASK}`
  }
  return MASK
}

// A header argument (Authorization: Bearer abc): its value masked when the name says secret. `more` says the value
// comes in the next argument (Authorization: then Bearer then abc, or a bare scheme).
function header(arg: string): { shown: string; more: boolean } {
  const colon = arg.indexOf(':')
  const name = arg.slice(0, colon).trim()
  if (colon < 1 || !/^[\w-]+$/.test(name) || !SECRET_HEADER.test(name)) return { shown: arg, more: false }
  const value = arg.slice(colon + 1)
  if (!value.trim() || SCHEME.test(value.trim())) return { shown: arg, more: true }
  return { shown: `${arg.slice(0, colon + 1)}${value.match(/^\s*/)![0]}${hidden(value)}`, more: false }
}

// A URL's user and password (postgres://me:pw@host, https://tok3n@host) and secret-named query values masked.
function url(arg: string) {
  const start = arg.indexOf('://')
  if (start < 0) return arg
  const head = arg.slice(0, start + 3)
  let rest = arg.slice(start + 3)
  const at = rest.lastIndexOf('@')
  if (at > 0) {
    const info = rest.slice(0, at)
    const colon = info.indexOf(':')
    const user = colon < 0 ? info : info.slice(0, colon)
    const password = colon < 0 ? undefined : info.slice(colon + 1)
    // An @ further along the path (https://host/@scope), or host:port before it, isn't a user.
    const inPath = /[/?#\s]/.test(user) || (password !== undefined && (/^\d*(?:[/?#]|$)/.test(password) || /[?#\s]/.test(password)))
    if (!inPath && password !== undefined) rest = `${user}:${standIn(password) ? password : MASK}${rest.slice(at)}`
    // A user with no password is a token when it looks like one: long, or letters with digits.
    else if (!inPath && !standIn(user) && (user.length >= 20 || (user.length >= 8 && /\d/.test(user) && /[a-z]/i.test(user)))) rest = `${MASK}${rest.slice(at)}`
  }
  const query = rest.indexOf('?')
  if (query < 0) return head + rest
  const params = rest
    .slice(query + 1)
    .split(/([&;#])/)
    .map((piece) => {
      const eq = piece.indexOf('=')
      return eq > 0 && SECRET_WORD.test(piece.slice(0, eq)) ? piece.slice(0, eq + 1) + hidden(piece.slice(eq + 1)) : piece
    })
  return head + rest.slice(0, query + 1) + params.join('')
}

// One argument on its own: name=value where the name says secret (--token=…, API_KEY=…, --env=API_KEY=…), secret keys
// in JSON ({"apiKey":"…"}), and then, when it has spaces in it (a whole command, as in sh -c "…"), each of its words as a
// line's, else any URL in it.
function plain(arg: string, depth: number) {
  const eq = arg.indexOf('=')
  const name = arg.slice(0, eq)
  if (eq > 0 && /^-{0,2}[\w.-]+$/.test(name)) {
    if (SECRET_WORD.test(name)) return `${name}=${hidden(arg.slice(eq + 1))}`
    const inner = name.startsWith('-') ? /^([\w.-]+)=/.exec(arg.slice(eq + 1)) : null
    if (inner && SECRET_WORD.test(inner[1]!)) return `${name}=${inner[0]}${hidden(arg.slice(eq + 1 + inner[0].length))}`
  }
  const text = arg.includes('":') ? arg.replace(JSON_VALUE, (all, key: string, value: string) => (SECRET_WORD.test(key) ? `${key}${hidden(value)}"` : all)) : arg
  return depth < 3 && /\s/.test(text) ? commandWords(text, depth) : text.includes('://') ? url(text) : pieces(text)
}

// Not a URL, but secret-named values after ?, & or ; in it (x?pwd=…, a;token=…), as in a URL's query.
function pieces(text: string) {
  const split = text.split(/([?&;])/)
  return split.map((piece, i) => {
    const eq = piece.indexOf('=')
    return i > 1 && i % 2 === 0 && eq > 0 && /^[\w.-]+$/.test(piece.slice(0, eq)) && SECRET_WORD.test(piece.slice(0, eq)) ? piece.slice(0, eq + 1) + hidden(piece.slice(eq + 1)) : piece
  }).join('')
}

// A string value in JSON: {"apiKey":"…"}.
const JSON_VALUE = /("[\w.-]+"\s*:\s*")([^"\\]*)"/g
// A shell word: plain characters and quoted runs ("…", '…', an unclosed one to the end), and the quotes in one.
const SHELL_WORD = /(?:[^\s"']+|"[^"]*(?:"|$)|'[^']*(?:'|$))+/g
const QUOTES = /["']/g

// A whole command in one argument: its words (a quoted word is one) masked like a line's arguments, with the spaces and
// quotes kept. At most three deep (sh -c "bash -c '…'"), so a long one stays linear.
function commandWords(text: string, depth: number) {
  const spans = [...text.matchAll(SHELL_WORD)].map((match): [start: number, end: number] => [match.index, match.index + match[0].length])
  // A word quoted whole is read inside its quotes; one with quotes in it (--header="Authorization: …") without them, and
  // shown that way only when something in it was masked.
  const quoted = spans.map(([start, end]) => {
    const quote = text[start]
    return (quote === '"' || quote === "'") && end - start > 1 && text[end - 1] === quote && text.indexOf(quote, start + 1) === end - 1 ? quote : ''
  })
  const read = spans.map(([start, end], i) => (quoted[i] ? text.slice(start + 1, end - 1) : text.slice(start, end).replace(QUOTES, '')))
  const shown = masks(read, depth + 1)
  const line: string[] = []
  let last = 0
  spans.forEach(([start, end], i) => {
    line.push(text.slice(last, start), quoted[i] ? quoted[i] + shown[i]! + quoted[i] : shown[i] === read[i] ? text.slice(start, end) : shown[i]!)
    last = end
  })
  line.push(text.slice(last))
  return line.join('')
}

/** A command and its arguments (or an address alone), each argument with its secrets masked. */
export const maskedArgs = (parts: string[]): string[] => masks(parts, 0)

function masks(parts: string[], depth: number): string[] {
  let next: 'flag' | 'header' | 'value' | undefined
  const shown = parts.map((arg) => {
    const after = next
    next = undefined
    if (after === 'value') {
      if (SCHEME.test(arg)) {
        next = 'value'
        return arg
      }
      return hidden(arg)
    }
    if (after === 'flag' && !arg.startsWith('-')) return hidden(arg)
    if (after === 'header') {
      const one = header(arg)
      if (one.more) next = 'value'
      if (one.shown !== arg || one.more) return one.shown
    }
    if (arg === '-H' || arg === '--header') {
      next = 'header'
      return arg
    }
    const inline = /^(-H|--header=)(.+)$/s.exec(arg)
    if (inline) {
      const one = header(inline[2]!)
      if (one.more) next = 'value'
      return inline[1]! + one.shown
    }
    if (/^--?[\w-]+$/.test(arg) && SECRET_WORD.test(arg)) {
      next = 'flag'
      return arg
    }
    return plain(arg, depth)
  })
  return shown.map((arg) => arg.replace(TOKEN_SHAPE, MASK))
}

/** A command and its arguments (or an address alone) as one line to show, secrets masked. */
export const maskedParts = (parts: string[]) => maskedArgs(parts).join(' ')

/** Well-known token shapes masked wherever they are in a text, which is left alone otherwise. */
export const withoutTokens = (text: string) => text.replace(TOKEN_SHAPE, MASK)

/**
 * An error or other prose with its token shapes, and any secret in an address, masked. Not read as a command line, so
 * "--api-key is required" stays whole.
 */
export const maskedText = (text: string) =>
  withoutTokens(
    text
      .split(/(\s+)/)
      .map((word) => (word.includes('://') ? url(word) : word))
      .join(''),
  )

/** The values maskedArgs hides in a command's arguments or an address, for masking where a server's error repeats one.
 * Short ones are left out: they're as likely to be ordinary words (--auth none). */
export function keysIn(parts: string[]): string[] {
  const shown = maskedArgs(parts)
  return parts.flatMap((arg, i) => {
    if (arg === shown[i]) return []
    const [before, ...rest] = shown[i]!.split(MASK)
    if (!arg.startsWith(before!)) return []
    const keys: string[] = []
    let from = before!.length
    for (const after of rest) {
      const to = after ? arg.indexOf(after, from) : arg.length
      if (to < 0) break
      keys.push(arg.slice(from, to))
      from = to + after.length
    }
    return keys.filter((key) => key.length >= 8)
  })
}

/**
 * A value that's a key whatever it's called: it starts as a known token does, or it's a long run of letters and digits
 * mixed. Looser than masking is, for Share: leaving out something harmless costs less than handing on a key.
 */
export function looksSecret(value: string) {
  const bare = value.trim().replace(/^Bearer\s+/i, '')
  if (TOKEN_START.test(bare)) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bare)) return true
  if (bare.length < 24 || /^[./~]|:\/\//.test(bare)) return false
  // Words joined by dashes (server-memory-2-preview) are a name, not a key.
  if (/^[a-z0-9-]+$/.test(bare) && bare.includes('-') && bare.split('-').every((part) => part.length < 16)) return false
  return /^[A-Za-z0-9_\-+/=.]+$/.test(bare) && /\d/.test(bare) && /[A-Za-z]/.test(bare)
}

/** A value that is a key, or has one in it as a line shows it (postgres://me:pw@host, TOKEN=…). */
export const holdsKey = (value: string) => looksSecret(value) || maskedParts([value]) !== value
