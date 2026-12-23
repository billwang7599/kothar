// The "Add your own" box: one paste that may be an address, a README's JSON snippet, or a command line, read into one
// or more servers to add. Kothar works out each one's name and kind, and keeps secret-looking values (API keys, tokens,
// an Authorization header) for the secrets file, never servers.json.
import { freeId } from './catalog.ts'
import type { ServerConfig } from './store.ts'
import { isRecord } from './util.ts'

// A server read from a paste, before it's given an id and its secrets are split off.
export type Draft = {
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  url?: string
  env: Record<string, string>
  headers: Record<string, string>
}

// What the box says when it can't read a paste: what it expected instead.
export const EXPECTED =
  'Paste an https address (https://mcp.example.com/mcp), a config snippet ({"mcpServers": {…}}), or a command (npx -y some-mcp-server, uvx …, docker run …)'

// Commands a server is commonly run with; anything else must be a path (/usr/local/bin/x, ./x, ~/x).
const RUNNERS = ['npx', 'node', 'npm', 'pnpm', 'bunx', 'bun', 'deno', 'uvx', 'uv', 'python', 'python3', 'pipx', 'docker', 'podman']

const stringsOf = (value: unknown) =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string' || typeof e[1] === 'number').map(([k, v]) => [k, String(v)])) : {}

// Splits a command line into words as a shell would: quotes, backslashes, and \-newline continuations.
export function words(line: string): string[] {
  const out: string[] = []
  let word = ''
  let started = false
  let quote: '"' | "'" | undefined
  const text = line.replace(/\\\r?\n/g, ' ')
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      if (c === quote) quote = undefined
      else if (c === '\\' && quote === '"' && i + 1 < text.length) word += text[++i]
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      started = true
    } else if (c === '\\' && i + 1 < text.length) {
      word += text[++i]
      started = true
    } else if (/\s/.test(c)) {
      if (started) out.push(word)
      word = ''
      started = false
    } else {
      word += c
      started = true
    }
  }
  if (quote) throw new Error('A quote in the command is never closed')
  if (started) out.push(word)
  return out
}

// A readable name from a package or image: @modelcontextprotocol/server-memory → memory, mcp-server-fetch → fetch.
export function nameOfPackage(spec: string) {
  const bare = spec.replace(/^(?:npm:|jsr:)/, '').replace(/(.)@[^/]*$/, '$1').replace(/:[\w.-]+$/, '')
  const last = bare.split('/').filter(Boolean).at(-1) ?? bare
  const cleaned = last
    .replace(/\.(?:m?js|ts|py)$/, '')
    .replace(/^(?:mcp-server-|server-|mcp-)/, '')
    .replace(/(?:-mcp-server|-mcp|-server)$/, '')
  return cleaned || last
}

// A name from an address's host: mcp.linear.app → Linear, api.githubcopilot.com → Githubcopilot.
export function nameOfUrl(url: URL) {
  const parts = url.hostname.split('.').filter((part) => !['mcp', 'api', 'www', 'server', 'remote'].includes(part))
  const core = parts.length > 1 ? parts.at(-2)! : (parts[0] ?? url.hostname)
  return core.charAt(0).toUpperCase() + core.slice(1)
}

const transportOfUrl = (url: string, type?: unknown): 'http' | 'sse' =>
  type === 'sse' ? 'sse' : type === 'http' || type === 'streamable-http' || type === 'streamableHttp' ? 'http' : /\/sse\/?(?:\?.*)?$/.test(url) ? 'sse' : 'http'

const checkUrl = (text: string) => {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`"${text.slice(0, 60)}" isn't an address`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`"${text.slice(0, 60)}" isn't an http or https address`)
  return url
}

// The first word after a runner that names what it runs: the package for npx/uvx, the image for docker run.
function packageOf(command: string, args: string[]) {
  const base = command.split('/').at(-1)!
  if (base === 'docker' || base === 'podman') {
    // docker run [flags] IMAGE [args]: flags that take a value skip it.
    const takes = new Set(['-e', '--env', '-v', '--volume', '--name', '-p', '--publish', '--network', '--env-file', '-w', '--workdir', '-u', '--user', '--entrypoint', '--mount', '--platform'])
    for (let i = args[0] === 'run' ? 1 : 0; i < args.length; i++) {
      const arg = args[i]!
      if (takes.has(arg)) i++
      else if (!arg.startsWith('-')) return arg
    }
    return undefined
  }
  const skip = new Set(['-y', '--yes', '-q', '--quiet', 'run', 'dlx', 'x', 'exec', 'tool', '--from'])
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-p' || arg === '--package' || arg === '--from' || arg === '--with' || arg === '--python') {
      i++
      continue
    }
    if (skip.has(arg) || arg.startsWith('-')) continue
    return arg
  }
  return undefined
}

// The environment a docker run passes in with -e NAME (no value): the user still has to give each one.
function dockerEnv(args: string[]) {
  const env: Record<string, string> = {}
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-e' || args[i] === '--env') && args[i + 1]) {
      const [name, ...value] = args[i + 1]!.split('=')
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name!)) env[name!] = value.join('=')
      i++
    }
  }
  return env
}

// One server from a command line, with leading NAME=value words as its environment.
function fromCommand(line: string): Draft {
  const all = words(line)
  const env: Record<string, string> = {}
  while (all.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(all[0]!)) {
    const [name, ...value] = all.shift()!.split('=')
    env[name!] = value.join('=')
  }
  const [command, ...args] = all
  if (!command) throw new Error(EXPECTED)
  if (command === 'claude' && args[0] === 'mcp' && args[1] === 'add') return fromClaudeAdd(args.slice(2))
  const isPath = /^(?:\/|\.\.?\/|~\/)/.test(command)
  if (!isPath && !RUNNERS.includes(command)) throw new Error(`Kothar doesn't know how to run "${command.slice(0, 40)}". ${EXPECTED}`)
  const spec = packageOf(command, args)
  const name = spec ? nameOfPackage(spec) : nameOfPackage(args.find((a) => !a.startsWith('-')) ?? command)
  const docker = command === 'docker' || command === 'podman' ? dockerEnv(args) : {}
  return { name, transport: 'stdio', command, args, env: { ...docker, ...env }, headers: {} }
}

// A README's `claude mcp add [--transport t] [-e K=v] [-H "N: v"] name <url | -- command …>`.
function fromClaudeAdd(args: string[]): Draft {
  let transport: string | undefined
  const env: Record<string, string> = {}
  const headers: Record<string, string> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') {
      rest.push(...args.slice(i + 1))
      break
    }
    if (arg === '--transport' || arg === '-t') transport = args[++i]
    else if (arg === '--scope' || arg === '-s') i++
    else if (arg === '--env' || arg === '-e') {
      const [name, ...value] = (args[++i] ?? '').split('=')
      if (name) env[name] = value.join('=')
    } else if (arg === '--header' || arg === '-H') {
      const header = args[++i] ?? ''
      const at = header.indexOf(':')
      if (at > 0) headers[header.slice(0, at).trim()] = header.slice(at + 1).trim()
    } else rest.push(arg)
  }
  const [name, target, ...more] = rest
  if (!name || !target) throw new Error('A claude mcp add line needs a name and then an address or a command')
  if (/^https?:\/\//.test(target)) {
    checkUrl(target)
    return { name, transport: transportOfUrl(target, transport), url: target, env: {}, headers }
  }
  return { name, transport: 'stdio', command: target, args: more, env, headers: {} }
}

// One server from a JSON object: command/args/env, or url/headers (also serverUrl, httpUrl and type, as other apps write).
export function fromObject(name: string | undefined, value: Record<string, unknown>): Draft {
  const url = [value.url, value.serverUrl, value.httpUrl].find((u): u is string => typeof u === 'string')
  if (url) {
    const parsed = checkUrl(url.trim())
    return {
      name: name ?? nameOfUrl(parsed),
      transport: value.httpUrl ? 'http' : transportOfUrl(url, value.type ?? value.transport),
      url: url.trim(),
      env: {},
      headers: stringsOf(value.headers),
    }
  }
  if (typeof value.command === 'string' && value.command.trim()) {
    const list = Array.isArray(value.args) ? value.args.filter((a): a is string => typeof a === 'string' || typeof a === 'number').map(String) : []
    // "command": "npx -y x" with no args is split as a shell would.
    const [command, ...inline] = list.length ? [value.command.trim()] : words(value.command)
    const args = [...inline, ...list]
    const spec = packageOf(command!, args)
    return {
      name: name ?? nameOfPackage(spec ?? command!),
      transport: 'stdio',
      command: command!,
      args,
      env: { ...(command === 'docker' ? dockerEnv(args) : {}), ...stringsOf(value.env) },
      headers: {},
    }
  }
  throw new Error(`${name ? `"${name}"` : 'That server'} has neither a "command" nor a "url"`)
}

const looksLikeServer = (value: unknown) => isRecord(value) && ['command', 'url', 'serverUrl', 'httpUrl'].some((key) => typeof value[key] === 'string')

// JSON as READMEs show it: maybe a fragment ("name": {…}), maybe with trailing commas or // comments.
function readJson(text: string): unknown {
  const attempts = [text, `{${text}}`]
  const relaxed = (s: string) => s.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')
  let first: unknown
  for (const attempt of attempts.flatMap((a) => [a, relaxed(a)])) {
    try {
      return JSON.parse(attempt)
    } catch (error) {
      first ??= error
    }
  }
  throw new Error(`That looks like JSON but doesn't read: ${(first as Error).message}`)
}

// A server.json someone shared (Share, or a Marketplace server's file): its server, named as the file names it, with its
// sign-in key left blank, so the Keys form asks for it.
function fromServerFile(file: Record<string, unknown>): Draft {
  const draft = fromObject(typeof file.name === 'string' && file.name.trim() ? file.name.trim() : undefined, file.server as Record<string, unknown>)
  const signIn = isRecord(file.signIn) ? file.signIn : {}
  if (signIn.kind !== 'apiKey') return draft
  if (draft.transport === 'stdio' && typeof signIn.env === 'string') return { ...draft, env: { ...draft.env, [signIn.env]: '' } }
  if (draft.transport !== 'stdio' && typeof signIn.header === 'string') return { ...draft, headers: { ...draft.headers, [signIn.header]: '' } }
  return draft
}

// The servers in a JSON snippet: {"mcpServers": {…}}, VS Code's {"servers": {…}}, a bare {"name": {…}}, one server, or a
// shared server.json.
export function fromJson(text: string): Draft[] {
  const parsed = readJson(text)
  if (!isRecord(parsed)) throw new Error(`Expected a JSON object. ${EXPECTED}`)
  if (isRecord(parsed.server) && isRecord(parsed.signIn) && looksLikeServer(parsed.server)) return [fromServerFile(parsed)]
  if (looksLikeServer(parsed)) return [fromObject(undefined, parsed)]
  const nested = isRecord(parsed.mcp) && isRecord(parsed.mcp.servers) ? parsed.mcp.servers : undefined
  const map = isRecord(parsed.mcpServers) ? parsed.mcpServers : isRecord(parsed.servers) ? parsed.servers : (nested ?? parsed)
  const entries = Object.entries(map).filter(([, value]) => isRecord(value))
  if (!entries.length || !entries.every(([, value]) => looksLikeServer(value))) {
    throw new Error(`No server in that JSON. Expected {"mcpServers": {"name": {"command": …}}} or {"url": …}`)
  }
  return entries.map(([name, value]) => fromObject(name, value as Record<string, unknown>))
}

// Everything a paste holds, in order. Throws with what was expected when it holds nothing Kothar can add.
export function parsePaste(text: string): Draft[] {
  const trimmed = text.trim()
  if (!trimmed) throw new Error(EXPECTED)
  if (/^[{[]/.test(trimmed) || /^"[^"\n]*"\s*:/.test(trimmed)) return fromJson(trimmed)
  // Several addresses or commands, one a line, add several; a \-continued command is one.
  const lines = trimmed.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map((line) => line.trim().replace(/^\$\s+/, '')).filter((line) => line && !line.startsWith('#'))
  return lines.map((line) => {
    if (/^https?:\/\//.test(line)) {
      if (/\s/.test(line)) throw new Error(`"${line.slice(0, 60)}" has a space in it. Put one address a line.`)
      const url = checkUrl(line)
      return { name: nameOfUrl(url), transport: transportOfUrl(line), url: line, env: {}, headers: {} }
    }
    return fromCommand(line)
  })
}

// How the preview names a draft's kind: "remote", "remote (SSE)", "runs npx".
export const kindOf = (draft: Pick<Draft, 'transport' | 'command'>) =>
  draft.transport === 'stdio' ? `runs ${draft.command!.split('/').at(-1)}` : draft.transport === 'sse' ? 'remote (SSE)' : 'remote'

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
const MASK = '•••'
const SECRET_WORD = /key|token|secret|password|passwd|pwd|auth|credential/i
// A header whose value is a secret: Authorization, Cookie, X-API-Key, ….
const SECRET_HEADER = /key|token|secret|password|passwd|credential|auth|cookie|session/i
// An auth scheme ahead of the secret, kept readable: Bearer abc → Bearer •••.
const SCHEME = /^(?:bearer|basic|token|bot|digest)$/i
// A stand-in for a value, not the value: ${AUTH_HEADER}, $TOKEN, <your-token>, {{key}}.
const standIn = (value: string) => /^\$\{[^}]*\}$|^\$[A-Za-z_]\w*$|^<[^>]*>$|^\{\{[^}]*\}\}$/.test(value)
// Well-known token shapes, wherever they are.
const TOKEN_SHAPE = /\b(?:gh[pousr]_|github_pat_|sk-|sk_live_|xox[abpr]-|glpat-|AKIA|AIza)[\w-]{6,}/g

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

// A value a README leaves for the user to fill in: <your-token>, ${API_KEY}, YOUR_API_KEY, xxx, ….
export const placeholder = (value: string) =>
  !value.trim() || /^<.*>$|^\$\{.*\}$|^\{\{.*\}\}$|^your[_\s-]|[_-]here$|^x{3,}$|^\.\.\.$|^…$|^(?:Bearer\s+)?(?:<.*>|\$\{.*\}|YOUR[_-].*|x{3,})$/i.test(value.trim())

// A new server (off until the user turns it on) and its secrets, from a draft. Secret-looking values go to secrets;
// ones left as placeholders aren't kept, so the Keys form shows them as "Not set".
export function serverFromDraft(
  draft: Draft,
  taken: string[],
  now: Date,
): { server: ServerConfig; secrets: { env?: Record<string, string>; headers?: Record<string, string> }; unset: string[] } {
  const name = draft.name.trim() || 'Server'
  const id = freeId(name, taken)
  const common = { id, name, enabled: false, approval: 'ask' as const, spaces: 'all' as const, publisher: 'You', official: false, addedAt: now.toISOString() }
  const split = (values: Record<string, string>) => {
    const plain: Record<string, string> = {}
    const secret: Record<string, string> = {}
    const names: string[] = []
    const unset: string[] = []
    for (const [key, value] of Object.entries(values)) {
      if (!secretName(key) && !placeholder(value)) {
        plain[key] = value
        continue
      }
      names.push(key)
      if (placeholder(value)) unset.push(key)
      else secret[key] = value
    }
    return { plain, secret, names, unset }
  }
  if (draft.transport === 'stdio') {
    const env = split(draft.env)
    return {
      server: { ...common, transport: 'stdio', command: draft.command!, args: draft.args ?? [], env: env.plain, secretEnv: env.names, auth: env.names.length ? 'token' : 'none' },
      secrets: Object.keys(env.secret).length ? { env: env.secret } : {},
      unset: env.unset,
    }
  }
  const headers = split(draft.headers)
  return {
    server: { ...common, transport: draft.transport, url: draft.url!, headers: headers.plain, secretHeaders: headers.names, auth: headers.names.length ? 'token' : 'none' },
    secrets: Object.keys(headers.secret).length ? { headers: headers.secret } : {},
    unset: headers.unset,
  }
}

// KEY=value lines (env) or Name: value lines (headers), as the Edit details fold takes them.
export function pairs(text: string, separator: '=' | ':') {
  return Object.fromEntries(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf(separator)
        if (at < 1) throw new Error(`"${line.slice(0, 40)}" isn't ${separator === '=' ? 'KEY=value' : 'Name: value'}`)
        return [line.slice(0, at).trim(), line.slice(at + 1).trim()]
      }),
  )
}

// The same lines back, for the fold's starting text.
export const linesOf = (values: Record<string, string>, separator: '=' | ':') =>
  Object.entries(values)
    .map(([key, value]) => `${key}${separator === '=' ? '=' : ': '}${value}`)
    .join('\n')
