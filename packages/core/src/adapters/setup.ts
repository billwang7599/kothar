// What adapters read for UserSetup beyond recent folders: an engine's MCP servers, skill folders and global
// instruction files, from config files under the user's home config folders (~/.claude, ~/.codex, ~/.gemini, …),
// never a project folder, so no macOS folder prompt fires. One small shell script through the Machine (so it works on
// a remote box too) reads the config files and only measures the rest: instruction files are linked, not copied, so
// their text isn't read here; a skills folder is only counted. Nothing is written.
import type { SetupImportCommand } from '@kothar/extension-api'
import type { Machine, SetupInstructions, SetupLeft, SetupServer, SetupSkills } from '../shared.ts'
import { isRecord } from '../util.ts'

const SETUP_TIMEOUT_MS = 10_000
// Config files past this aren't read (a ~/.claude.json with a long history can be large, but not this large).
const MAX_CONFIG_BYTES = 8_000_000
// Commands folders: at most this many .md files, each read only up to this size.
const MAX_COMMANDS = 200
const MAX_COMMAND_BYTES = 256_000

// Each argument is a kind and a path: C: a config file to read, I: an instruction file to measure, S: a skills
// folder to count, N: a folder whose .md files to count, M: a commands folder whose .md files (below it too) to read. Each answer starts with the record separator (\036), its kind, a number, a tab and the path.
const PROBE = `
for p in "$@"; do
  k="\${p%%:*}"; f="\${p#*:}"
  case "$k" in
    C) if [ -f "$f" ]; then s=$(wc -c < "$f" | tr -d ' '); printf '\\036C%s\\t%s\\n' "$s" "$f"; [ "$s" -le ${MAX_CONFIG_BYTES} ] && cat "$f"; fi ;;
    I) if [ -f "$f" ]; then s=$(wc -c < "$f" | tr -d ' '); printf '\\036I%s\\t%s\\n' "$s" "$f"; fi ;;
    S) if [ -d "$f" ]; then n=0; for m in "$f"/*/SKILL.md; do [ -f "$m" ] && n=$((n+1)); done; printf '\\036S%s\\t%s\\n' "$n" "$f"; fi ;;
    N) if [ -d "$f" ]; then n=0; for m in "$f"/*.md; do [ -f "$m" ] && n=$((n+1)); done; printf '\\036N%s\\t%s\\n' "$n" "$f"; fi ;;
    M) [ -d "$f" ] && find "$f" -type f -name '*.md' 2>/dev/null | sort | head -n ${MAX_COMMANDS} | while IFS= read -r m; do s=$(wc -c < "$m" | tr -d ' '); printf '\\036M%s\\t%s\\n' "$s" "$m"; [ "$s" -le ${MAX_COMMAND_BYTES} ] && cat "$m"; done ;;
  esac
done
true`

export type SetupPaths = { configs?: string[]; instructions?: string[]; skills?: string[]; commands?: string[]; counted?: string[] }
// commands: each command file's path and text; counted: how many .md files each counted folder holds.
export type SetupFiles = { configs: Map<string, string>; instructions: SetupInstructions[]; skills: SetupSkills[]; commands: Map<string, string>; counted: Map<string, number> }

/** Reads the config files, and measures the instruction files and skill folders, that exist. */
export async function readSetupFiles(machine: Machine, paths: SetupPaths): Promise<SetupFiles> {
  const args = [
    ...(paths.configs ?? []).map((p) => `C:${p}`),
    ...(paths.instructions ?? []).map((p) => `I:${p}`),
    ...(paths.skills ?? []).map((p) => `S:${p}`),
    ...(paths.commands ?? []).map((p) => `M:${p}`),
    ...(paths.counted ?? []).map((p) => `N:${p}`),
  ]
  const empty: SetupFiles = { configs: new Map(), instructions: [], skills: [], commands: new Map(), counted: new Map() }
  if (!args.length) return empty
  const result = await machine.run('/bin/sh', ['-c', PROBE, 'kothar-setup', ...args], { cwd: '/', timeoutMs: SETUP_TIMEOUT_MS }).catch(() => null)
  return result ? parseSetupFiles(result.stdout) : empty
}

/** The probe's output: its records, split on the record separator. */
export function parseSetupFiles(stdout: string): SetupFiles {
  const files: SetupFiles = { configs: new Map(), instructions: [], skills: [], commands: new Map(), counted: new Map() }
  for (const record of stdout.split('\u001e')) {
    const line = record.indexOf('\n')
    const head = line < 0 ? record : record.slice(0, line)
    const tab = head.indexOf('\t')
    if (tab < 1) continue
    const kind = head[0]
    const count = Number(head.slice(1, tab))
    const path = head.slice(tab + 1)
    if (!Number.isFinite(count) || !path.startsWith('/')) continue
    if (kind === 'C' && count <= MAX_CONFIG_BYTES) files.configs.set(path, line < 0 ? '' : record.slice(line + 1))
    else if (kind === 'I' && count > 0) files.instructions.push({ path, bytes: count })
    else if (kind === 'S' && count > 0) files.skills.push({ path, count })
    else if (kind === 'M' && count <= MAX_COMMAND_BYTES) files.commands.set(path, line < 0 ? '' : record.slice(line + 1))
    else if (kind === 'N') files.counted.set(path, count)
  }
  return files
}

const strings = (value: unknown): Record<string, string> =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
const stringList = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

/** A file's JSON, or undefined when it's missing or doesn't parse. */
export function jsonOf(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// How an app reads a server's url without a type: Claude's apps take a url as streamable HTTP; Gemini CLI's url is SSE
// and its httpUrl streamable HTTP.
export type UrlDialect = 'claude' | 'gemini'

const transportOf = (url: string, type: unknown, dialect: UrlDialect, httpUrl: boolean): SetupServer['transport'] => {
  if (httpUrl) return 'http'
  const named = typeof type === 'string' ? type.toLowerCase() : ''
  if (named === 'sse') return 'sse'
  if (named === 'http' || named === 'streamable-http' || named === 'streamablehttp') return 'http'
  if (dialect === 'gemini') return 'sse'
  return /\/sse\/?$/.test(url) ? 'sse' : 'http'
}

/** The servers in an mcpServers map (Claude Desktop, Claude Code, Cursor, Gemini, pi): disabled and malformed ones skipped. */
export function serversFromMap(map: unknown, file: string, dialect: UrlDialect = 'claude', app?: string): SetupServer[] {
  if (!isRecord(map)) return []
  return Object.entries(map).flatMap(([name, value]): SetupServer[] => {
    if (!isRecord(value) || value.disabled === true || value.enabled === false) return []
    const base = { name, file, ...(app && { app }) }
    const httpUrl = typeof value.httpUrl === 'string' ? value.httpUrl : undefined
    const url = httpUrl ?? [value.url, value.serverUrl].find((u): u is string => typeof u === 'string')
    if (url) {
      const headers = strings(value.headers)
      return [{ ...base, transport: transportOf(url, value.type ?? value.transport, dialect, !!httpUrl), url, ...(Object.keys(headers).length && { headers }) }]
    }
    if (typeof value.command !== 'string' || !value.command.trim()) return []
    const env = strings(value.env)
    return [{ ...base, transport: 'stdio', command: value.command, args: stringList(value.args), ...(Object.keys(env).length && { env }) }]
  })
}

// --- Codex's config.toml: only what [mcp_servers.<name>] tables use ---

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

/**
 * Codex's MCP servers, from config.toml's [mcp_servers.<name>] tables: command, args and env, or url (streamable
 * HTTP) with http_headers. Values Codex takes from the user's shell (env_vars, env_http_headers,
 * bearer_token_env_var) come over as ${NAME}, so Import can say they need setting. enabled = false is skipped.
 */
export function codexServers(text: string | undefined, file: string): SetupServer[] {
  if (text === undefined) return []
  const servers = parseToml(text).mcp_servers
  if (!isRecord(servers)) return []
  return Object.entries(servers).flatMap(([name, value]): SetupServer[] => {
    if (!isRecord(value) || value.enabled === false) return []
    if (typeof value.url === 'string') {
      const headers = { ...strings(value.http_headers) }
      for (const [header, variable] of Object.entries(strings(value.env_http_headers))) headers[header] = `\${${variable}}`
      if (typeof value.bearer_token_env_var === 'string') headers.Authorization = `Bearer \${${value.bearer_token_env_var}}`
      return [{ name, file, transport: 'http', url: value.url, ...(Object.keys(headers).length && { headers }) }]
    }
    if (typeof value.command !== 'string' || !value.command.trim()) return []
    const env = { ...strings(value.env) }
    for (const variable of stringList(value.env_vars)) env[variable] ??= `\${${variable}}`
    return [{ name, file, transport: 'stdio', command: value.command, args: stringList(value.args), ...(Object.keys(env).length && { env }) }]
  })
}

// --- What Claude Code leaves behind ---

const listOf = (value: unknown) => (Array.isArray(value) ? value : [])

/**
 * What Import won't bring from Claude Code, counted: its settings' permission rules that allow (and each project's
 * allowedTools in ~/.claude.json), the commands its hooks run, and its subagent definitions. Kinds with none are left out.
 */
export function claudeLeft(settings: unknown, config: unknown, agents: number): SetupLeft[] {
  const allow = isRecord(settings) && isRecord(settings.permissions) ? listOf(settings.permissions.allow).length : 0
  const projects = isRecord(config) && isRecord(config.projects) ? Object.values(config.projects) : []
  const allowed = projects.reduce((n: number, project) => n + (isRecord(project) ? listOf(project.allowedTools).length : 0), 0)
  const hooks = isRecord(settings) && isRecord(settings.hooks)
    ? Object.values(settings.hooks).flatMap(listOf).reduce((n: number, group) => n + (isRecord(group) ? listOf(group.hooks).length : 0), 0)
    : 0
  const left: SetupLeft[] = [
    { kind: 'permissions', count: allow + allowed },
    { kind: 'hooks', count: hooks },
    { kind: 'agents', count: agents },
  ]
  return left.filter((one) => one.count > 0)
}

// --- Claude Code's slash commands ---

/** A Markdown file's front matter (key: value lines, quotes taken off) and the text after it. */
export function frontMatterOf(text: string): { fields: Record<string, string>; body: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { fields: {}, body: text }
  const fields: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (pair) fields[pair[1]!.toLowerCase()] = pair[2]!.trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return { fields, body: text.slice(match[0].length) }
}

/**
 * The commands in commands folders, from the probe's files: each named after its file (frontend/component.md is
 * component, as Claude Code's /component), described by its front matter's description or else its first line. The
 * same name twice keeps the first, as the first folder wins.
 */
export function commandsFrom(roots: string[], files: Map<string, string>): SetupImportCommand[] {
  const commands: SetupImportCommand[] = []
  for (const [file, text] of files) {
    if (!roots.some((root) => file.startsWith(`${root}/`))) continue
    const name = file.split('/').at(-1)!.replace(/\.md$/i, '')
    if (!name || commands.some((c) => c.name === name)) continue
    const { fields, body } = frontMatterOf(text)
    const first = body.split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).find(Boolean) ?? ''
    const description = (fields.description || first || `The ${name} command`).slice(0, 300)
    commands.push({ name, file, description, body: body.trim(), ...(fields['argument-hint'] && { argumentHint: fields['argument-hint'] }) })
  }
  return commands
}

/** The commands in these folders, read through the Machine. */
export async function readCommands(machine: Machine, roots: string[]): Promise<SetupImportCommand[]> {
  if (!roots.length) return []
  const files = await readSetupFiles(machine, { commands: roots })
  return commandsFrom(roots, files.commands)
}
