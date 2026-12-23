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

const SECRET_WORD = 'key|token|secret|password|passwd|pwd|auth|credential'
const SECRETS: [RegExp, string][] = [
  // A URL's password: postgres://user:pw@host
  [/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1•••@'],
  // name=value where the name says secret: ?api_key=…, --token=…, TOKEN=…
  [new RegExp(`((?:^|[?&;\\s])[\\w.-]*(?:${SECRET_WORD})[\\w.-]*=)[^&\\s]+`, 'gi'), '$1•••'],
  // A flag that says secret, then its value: --api-key abc
  [new RegExp(`((?:^|\\s)--?[\\w-]*(?:${SECRET_WORD})[\\w-]*\\s+)(?!-)\\S+`, 'gi'), '$1•••'],
  // Well-known token shapes, wherever they are.
  [/\b(?:gh[pousr]_|github_pat_|sk-|sk_live_|xox[abpr]-|glpat-|AKIA|AIza)[\w-]{6,}/g, '•••'],
]

/** A server's command line or address as Import lists it (DetectedSetup.servers[].shown): secrets in it masked. */
export function maskedLine(server: SetupServer): string {
  const text = server.transport === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : (server.url ?? '')
  return SECRETS.reduce((shown, [find, put]) => shown.replace(find, put), text)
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
