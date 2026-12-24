// A server-only Marketplace entry: one short server.json with no code, naming an MCP server (what to run or where it
// is) and how you sign in to it. It's what the MCP servers tab lists from the Marketplace, beside the servers that come
// with Kothar, and what Share makes from a server you added yourself. The author's repo publishes it as a release
// asset, like an extension's manifest.json; Kothar checks it here, field by field, before it's listed.
//
// {
//   "id": "weather-now", "name": "Weather Now", "version": "1.0.0", "author": "ada",
//   "description": "Current weather and forecasts for any city.",
//   "server": { "command": "npx", "args": ["-y", "weather-now-mcp"], "env": { "UNITS": "metric" } },
//   "signIn": { "kind": "apiKey", "label": "API key", "env": "WEATHER_API_KEY" },
//   "docs": "https://github.com/ada/weather-now-mcp"
// }
//
// server is a command ({ command, args?, env?, folders? }) or an address ({ url, transport?: "http" | "sse" }). signIn
// is { kind: "none" }, { kind: "oauth" } (an address only), or { kind: "apiKey", label, env | header, prefix?, help? }:
// an environment variable for a command, a header for an address.
import { checkedFields, isRecord, onlyKeys, text } from './catalog-check.ts'

export const SERVER_FILE = 'server.json'
export const MAX_SERVER_FILE_BYTES = 16 * 1024

export type ServerFileSignIn =
  | { kind: 'none' }
  | { kind: 'oauth' }
  | { kind: 'apiKey'; label: string; env?: string; header?: string; prefix?: string; help?: string }

export type ServerFile = {
  id: string
  name: string
  version: string
  author: string
  description: string
  server:
    | { command: string; args?: string[]; env?: Record<string, string>; folders?: true }
    | { url: string; transport?: 'http' | 'sse' }
  signIn: ServerFileSignIn
  docs?: string
}

// An environment variable's name; a header's name (RFC 9110 token characters).
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/
const MAX_ARGS = 40

function strings(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_ARGS) throw new Error(`${what} must be a list of at most ${MAX_ARGS} words`)
  return value.map((item, i) => {
    // An empty argument is allowed (some servers take one); control characters never are.
    // oxlint-disable-next-line no-control-regex -- rejects control characters on purpose
    if (typeof item !== 'string' || item.length > 500 || /[\u0000-\u001f]/.test(item)) throw new Error(`${what} ${i + 1} must be text of at most 500 characters`)
    return item
  })
}

function env(value: unknown, what: string): Record<string, string> {
  if (!isRecord(value)) throw new Error(`${what} must be an object of names and values`)
  const out: Record<string, string> = {}
  for (const [name, item] of Object.entries(value)) {
    if (!ENV_NAME.test(name)) throw new Error(`${what} has "${name}", which isn't an environment variable name`)
    // oxlint-disable-next-line no-control-regex -- rejects control characters on purpose
    if (typeof item !== 'string' || item.length > 500 || /[\u0000-\u001f]/.test(item)) throw new Error(`${what} ${name} must be text of at most 500 characters`)
    out[name] = item
  }
  return out
}

const https = (value: unknown, what: string) => {
  const url = text(value, what, 500)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${what} must be an https address`)
  }
  // http only for this Mac (a server the author runs locally while trying it); https everywhere else.
  const local = parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  if (parsed.protocol !== 'https:' && !local) throw new Error(`${what} must be an https address`)
  if (parsed.username || parsed.password) throw new Error(`${what} can't hold a user name or password`)
  return url
}

// Throws, saying why, unless value is a server.json with exactly the known fields.
export function checkServerFile(value: unknown): ServerFile {
  const file = onlyKeys(value, SERVER_FILE, ['id', 'name', 'version', 'author', 'description', 'server', 'signIn'], ['docs'])
  const about = checkedFields(file, SERVER_FILE)
  const raw = isRecord(file.server) ? file.server : undefined
  if (!raw) throw new Error(`${SERVER_FILE} server must be an object`)
  let server: ServerFile['server']
  if (Object.hasOwn(raw, 'url')) {
    const at = onlyKeys(raw, `${SERVER_FILE} server`, ['url'], ['transport'])
    if (at.transport !== undefined && at.transport !== 'http' && at.transport !== 'sse') throw new Error(`${SERVER_FILE} server transport must be "http" or "sse"`)
    server = { url: https(at.url, `${SERVER_FILE} server url`), ...(at.transport === 'sse' && { transport: 'sse' as const }) }
  } else if (Object.hasOwn(raw, 'command')) {
    const run = onlyKeys(raw, `${SERVER_FILE} server`, ['command'], ['args', 'env', 'folders'])
    const command = text(run.command, `${SERVER_FILE} server command`, 200)
    if (/\s/.test(command)) throw new Error(`${SERVER_FILE} server command is one word; its arguments go in args`)
    if (run.folders !== undefined && run.folders !== true) throw new Error(`${SERVER_FILE} server folders must be true or left out`)
    server = {
      command,
      ...(run.args !== undefined && { args: strings(run.args, `${SERVER_FILE} server args`) }),
      ...(run.env !== undefined && { env: env(run.env, `${SERVER_FILE} server env`) }),
      ...(run.folders === true && { folders: true as const }),
    }
  } else {
    throw new Error(`${SERVER_FILE} server needs a command (it runs on your Mac) or a url (it's on the internet)`)
  }
  const local = 'command' in server
  const signIn = checkSignIn(file.signIn, local)
  const docs = file.docs === undefined ? undefined : https(file.docs, `${SERVER_FILE} docs`)
  return { ...about, server, signIn, ...(docs && { docs }) }
}

function checkSignIn(value: unknown, local: boolean): ServerFileSignIn {
  const what = `${SERVER_FILE} signIn`
  const kind = isRecord(value) ? value.kind : undefined
  if (kind === 'none' || kind === 'oauth') {
    onlyKeys(value, what, ['kind'])
    if (kind === 'oauth' && local) throw new Error(`${what} can be "oauth" only for a server with a url`)
    return { kind }
  }
  if (kind !== 'apiKey') throw new Error(`${what} kind must be "none", "apiKey" or "oauth"`)
  const key = onlyKeys(value, what, ['kind', 'label'], ['env', 'header', 'prefix', 'help'])
  const label = text(key.label, `${what} label`, 40)
  const help = key.help === undefined ? undefined : text(key.help, `${what} help`, 200)
  if (local) {
    if (key.header !== undefined || key.prefix !== undefined) throw new Error(`${what} for a command names an env, not a header`)
    if (typeof key.env !== 'string' || !ENV_NAME.test(key.env)) throw new Error(`${what} env must be an environment variable name`)
    return { kind, label, env: key.env, ...(help && { help }) }
  }
  if (key.env !== undefined) throw new Error(`${what} for a url names a header, not an env`)
  if (typeof key.header !== 'string' || !HEADER_NAME.test(key.header)) throw new Error(`${what} header must be a header name`)
  const prefix = key.prefix === undefined ? undefined : text(key.prefix, `${what} prefix`, 20)
  return { kind, label, header: key.header, ...(prefix && { prefix }), ...(help && { help }) }
}

// What the MCP servers tab reads for a listed server (ExtensionMarketListing.server), in the shape of its own catalog.
export function listingServerOf(file: ServerFile): Record<string, unknown> {
  const { server, signIn } = file
  const auth =
    signIn.kind === 'apiKey'
      ? { kinds: ['token'], token: { label: signIn.label, ...(signIn.env && { env: signIn.env }), ...(signIn.header && { header: signIn.header }), ...(signIn.prefix && { prefix: signIn.prefix }), ...(signIn.help && { help: signIn.help }) } }
      : { kinds: [signIn.kind === 'oauth' ? 'oauth' : 'none'] }
  return {
    ...('command' in server
      ? { transport: 'stdio', command: server.command, args: server.args ?? [], ...(server.env && { env: server.env }), ...(server.folders && { folders: true }) }
      : { transport: server.transport ?? 'http', url: server.url }),
    auth,
    version: file.version,
    ...(file.docs && { docs: file.docs }),
  }
}
