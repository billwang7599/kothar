// Import from your setup: the engines' MCP servers, skill folders and global instruction files (Adapter.userSetup),
// joined into one list each, the same one found by two engines listed once with both. Each server also says why it may
// not work once copied into Kothar (SetupAttention): a key it needs, a likely sign-in, or a program that isn't
// installed. Checking a program runs `command -v` through the Machine; a program inside a folder macOS guards
// (promptedFolders) isn't looked at, so the list never sets off a folder prompt.
import type { Adapter, DetectedSetup, Machine, SetupAttention, SetupServer, UserSetup } from './shared.ts'
import { within } from './util.ts'

const PROGRAM_TIMEOUT_MS = 5_000

// Where people's tools live that a desktop app's PATH often lacks.
const EXTRA_PATH = (home: string) => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`, `${home}/.bun/bin`, `${home}/.cargo/bin`, `${home}/.volta/bin`, `${home}/.deno/bin`]

// Prints each program given that can't be found.
const MISSING = `for c; do case "$c" in /*) [ -x "$c" ] || printf '%s\\n' "$c" ;; *) command -v "$c" >/dev/null 2>&1 || printf '%s\\n' "$c" ;; esac; done; true`

/** An environment variable or header that holds a secret, by its name. */
const secretName = (name: string) => /key|token|secret|password|passwd|credential|auth|cookie|session|pat$/i.test(name)

/** A value left for the user to fill in: empty, <your-token>, YOUR_API_KEY, xxx, …. */
const placeholder = (value: string) =>
  !value.trim() || /^<.*>$|^\{\{.*\}\}$|^your[_\s-]|[_-]here$|^x{3,}$|^\.\.\.$|^…$|^(?:Bearer\s+)?(?:<.*>|YOUR[_-].*|x{3,})$/i.test(value.trim())

/** The shell variables a value takes its text from (${NAME}, $NAME, ${env:NAME}), which Kothar doesn't fill in. */
const shellVariables = (value: string) =>
  [...value.matchAll(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => (m[1] ?? m[2])!)

/** Why a server may need the user once copied, from its config alone (no program check). */
export function attentionOf(server: SetupServer): SetupAttention[] {
  const needs: string[] = []
  for (const [name, value] of [...Object.entries(server.env ?? {}), ...Object.entries(server.headers ?? {})]) {
    const variables = shellVariables(value)
    if (variables.length) needs.push(...variables)
    else if (placeholder(value) && (secretName(name) || !value.trim())) needs.push(name)
  }
  const attention: SetupAttention[] = []
  const names = [...new Set(needs)]
  if (names.length) attention.push({ kind: 'token', text: `Needs ${names.join(', ')}` })
  else if (server.transport !== 'stdio' && !Object.keys(server.headers ?? {}).length) attention.push({ kind: 'signIn', text: 'May ask you to sign in' })
  return attention
}

const sameServer = (server: SetupServer) =>
  server.transport === 'stdio' ? `run ${[server.command, ...(server.args ?? [])].join('\u0000')}` : `url ${server.url!.replace(/\/$/, '')}`

// Masking a server's line, one argument at a time so a space inside one can't leak the rest of it. A copy lives in the
// MCP servers extension (extensions/mcp/masking.ts maskedParts), which can't import the core; both run the same table of
// cases (masked-line-cases.ts). Only string scans and anchored, linear patterns: a very long argument stays fast.
// A secret inside a URL's path (https://host/<token>/mcp) can't be told from a path, so it shows.
// Also shown, as they can't be told apart: a flag's value starting with - (--password -x), and user:digits/…@host,
// which reads as host:port. An argument with spaces in it (sh -c "…") is masked word by word, like a line.
const MASK = '•••'
const SECRET_WORD = /key|token|secret|password|passwd|pwd|auth|credential/i
// A header whose value is a secret: Authorization, Cookie, X-API-Key, ….
const SECRET_HEADER = /key|token|secret|password|passwd|credential|auth|cookie|session/i
// An auth scheme ahead of the secret, kept readable: Bearer abc → Bearer •••.
const SCHEME = /^(?:bearer|basic|token|bot|digest)$/i
// A stand-in for a value, not the value: ${AUTH_HEADER}, $TOKEN, <your-token>, {{key}}.
const standIn = (value: string) => /^\$\{[^}]*\}$|^\$[A-Za-z_]\w*$|^<[^>]*>$|^\{\{[^}]*\}\}$/.test(value)
// Well-known token shapes, wherever they are. The ones whose start is also how ordinary names start (npm_config_registry,
// hf_transfer, pk_users) need a long unbroken run after it.
const TOKEN_SHAPE =
  /\b(?:(?:gh[pousr]_|github_pat_|sk-|[spr]k_live_|xox[abprs]-|glpat-|AKIA|AIza)[\w-]{6,}|ya29\.[\w.-]{6,}|(?:npm_|hf_|lin_api_|[spr]k_(?:[A-Za-z0-9]+_)?)[A-Za-z0-9]{20,})/g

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

/** A server's command line or address as Import lists it (DetectedSetup.servers[].shown): secrets in it masked. */
export function maskedLine(server: SetupServer): string {
  return maskedParts(server.transport === 'stdio' ? [server.command ?? '', ...(server.args ?? [])] : [server.url ?? ''])
}

export type JoinOptions = { machine: Machine; home: string; prompted: string[] }

/** Every engine's setup as one list each, servers marked with what needs the user. A source is an engine, or an app an
 * extension found (Extension.findSetup), by its name. */
export async function joinSetups(adapters: Pick<Adapter, 'id'>[], setups: UserSetup[], options: JoinOptions): Promise<DetectedSetup> {
  const servers = new Map<string, DetectedSetup['servers'][number]>()
  const skills = new Map<string, DetectedSetup['skills'][number]>()
  const instructions = new Map<string, DetectedSetup['instructions'][number]>()
  const commands = new Map<string, DetectedSetup['commands'][number]>()
  const add = <T extends { engines: string[] }>(map: Map<string, T>, key: string, item: Omit<T, 'engines'>, engine: string) => {
    const seen = map.get(key)
    if (!seen) map.set(key, { ...item, engines: [engine] } as T)
    else if (!seen.engines.includes(engine)) seen.engines.push(engine)
  }
  setups.forEach((setup, i) => {
    const engine = adapters[i]!.id
    for (const server of setup.mcpServers ?? []) add(servers, sameServer(server), server, engine)
    for (const folder of setup.skills ?? []) add(skills, folder.path, folder, engine)
    for (const file of setup.instructions ?? []) add(instructions, file.path, file, engine)
    for (const command of setup.commands ?? []) add(commands, command.name, command, engine)
  })
  const list = [...servers.values()].map((server) => ({ ...server, attention: attentionOf(server) }))
  const missing = await missingPrograms(
    list.flatMap((server) => (server.command ? [server.command] : [])),
    options,
  )
  for (const server of list) {
    if (server.command && missing.has(server.command)) server.attention.unshift({ kind: 'program', text: `${server.command.split('/').at(-1)} isn’t installed` })
  }
  const left = setups.flatMap((setup, i) => (setup.left ?? []).map((one) => ({ ...one, engines: [adapters[i]!.id] })))
  return {
    ...(left.length && { left }),
    servers: list.map(({ attention, ...server }) => ({ ...server, shown: maskedLine(server), ...(attention.length && { attention }) })),
    skills: [...skills.values()],
    instructions: [...instructions.values()],
    commands: [...commands.values()],
  }
}

/** Which of these programs can't be found: by path, or on the PATH plus the usual tool folders. */
export async function missingPrograms(programs: string[], { machine, home, prompted }: JoinOptions): Promise<Set<string>> {
  const look = [...new Set(programs)].filter((program) => !program.startsWith('/') || !prompted.some((dir) => within(program, dir)))
  if (!look.length) return new Set()
  const path = [process.env.PATH ?? '/usr/bin:/bin', ...EXTRA_PATH(home)].join(':')
  const result = await machine
    .run('/bin/sh', ['-c', MISSING, 'kothar-programs', ...look], { cwd: '/', env: { ...stringEnv(), PATH: path }, timeoutMs: PROGRAM_TIMEOUT_MS })
    .catch(() => null)
  // A check that didn't run says nothing is missing rather than everything.
  if (!result || result.code !== 0) return new Set()
  return new Set(result.stdout.split('\n').filter((line) => look.includes(line)))
}

const stringEnv = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string'))
