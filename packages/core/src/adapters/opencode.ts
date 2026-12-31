import { join } from 'node:path'
import {
  THINKING_LEVELS,
  type AccountMethod,
  type AccountProvider,
  type AccountStatus,
  type EditDiff,
  type Adapter,
  type EngineToolSpec,
  type LocalModels,
  type Machine,
  type Sandbox,
  type SessionOptions,
  type ThinkingLevel,
  type ToolKind,
} from '../shared.ts'
import { acpKotharServer, acpStdioServer, kindOfAcp, levelsOfEfforts, startAcpSession, type AcpMcpServer, type AcpToolCall } from './acp.ts'
import { processUserEnv, type UserEnv } from './user-env.ts'
import type { EngineErrors } from './error-kind.ts'
import { engineEnded } from './exit-words.ts'
import { changed, diffOfPatch, diffOfTexts } from './edit-diff.ts'
import { type LaunchFiles, openLaunchFiles, PUT } from './launch-files.ts'
import { MCP_CALL_TIMEOUT_S, withFolders, withSchema } from './session-inputs.ts'

// OpenCode's own wording (1.17, Bun's fetch): "Unable to connect. Is the computer able to access the url?", a dropped
// socket.
export const OPENCODE_ERRORS: EngineErrors = { network: /unable to connect\. is the computer|socket connection was closed/i }

// OpenCode (opencode.ai) runs as `opencode acp`: the Agent Client Protocol over stdio (acp.ts). Its sessions take
// Kothar's MCP servers in session/new and ask before edits and commands with session/request_permission. Each session
// runs on config, data and state folders of its own, so none of the user's config, plugins, agents, instructions, MCP
// servers or session history load, with only the account's auth.json linked in.

const KINDS: Record<string, ToolKind> = {
  bash: 'shell',
  edit: 'edit',
  write: 'edit',
  patch: 'edit',
  apply_patch: 'edit',
  multiedit: 'edit',
  read: 'read',
  list: 'read',
  grep: 'search',
  glob: 'search',
  codesearch: 'search',
  webfetch: 'fetch',
  websearch: 'fetch',
}

const SUMMARY_FIELDS: Partial<Record<ToolKind, string[]>> = {
  shell: ['command', 'description'],
  edit: ['filePath', 'filepath', 'path'],
  read: ['filePath', 'filepath', 'path'],
  search: ['pattern', 'query'],
  fetch: ['url', 'query'],
}

// Clean runs: no external plugins. Errors reach Kothar only through OpenCode's log (ACP has no error stop reason).
const CLEAN_ARGS = ['--pure']
const LOG_ARGS = ['--print-logs', '--log-level', 'ERROR']

// Off for every OpenCode run: its update check, sharing, its own project and Claude Code files, downloads it does on
// its own. The config, data and state folders are per run (LAUNCH).
// Its internal plugins stay on: they are the provider sign-ins (ChatGPT, GitHub Copilot, xAI and others), without
// which those logins can neither be added nor used. --pure keeps out every plugin from outside.
const CLEAN_ENV = {
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_SHARE: '1',
  OPENCODE_DISABLE_PROJECT_CONFIG: '1',
  OPENCODE_DISABLE_CLAUDE_CODE: '1',
  OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: '1',
  OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1',
  OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
  OPENCODE_DISABLE_LSP_DOWNLOAD: '1',
}

// OpenCode's built-in tools (1.17). Off by default, as before: its own subagents (Kothar's workers replace them), its
// skills and its question tool, which ACP can't bring to Kothar.
const OPENCODE_TOOLS: EngineToolSpec[] = [
  { name: 'bash', capability: 'shell', group: 'core' },
  { name: 'edit', capability: 'edit', group: 'core' },
  { name: 'write', capability: 'edit', group: 'core' },
  { name: 'patch', capability: 'edit', group: 'core' },
  { name: 'apply_patch', capability: 'edit', group: 'core' },
  { name: 'multiedit', capability: 'edit', group: 'core' },
  { name: 'read', capability: 'read', group: 'core' },
  { name: 'list', capability: 'read', group: 'core' },
  { name: 'grep', capability: 'search', group: 'core' },
  { name: 'glob', capability: 'search', group: 'core' },
  { name: 'codesearch', capability: 'search', group: 'core' },
  { name: 'webfetch', capability: 'web', group: 'core' },
  { name: 'websearch', capability: 'web', group: 'core' },
  { name: 'task', capability: 'subagents', group: 'replaced' },
  { name: 'todowrite', capability: 'todos', group: 'replaced' },
  { name: 'plan_enter', capability: 'plan-mode', group: 'replaced' },
  { name: 'plan_exit', capability: 'plan-mode', group: 'replaced' },
  { name: 'skill', capability: 'skills', group: 'replaced', on: false },
  { name: 'question', capability: 'questions', group: 'outside' },
]

// Without tool choices from the core (tests, one-off callers): the tools OpenCode has always run without.
const TOOLS_OFF = ['task', 'skill', 'question']
// Experimental tools OpenCode may offer, off too with every tool off.
const EXPERIMENTAL = ['lsp', 'batch', 'todoread']

// OpenCode's `tools` config for a session: false for each tool off, true for one OpenCode would leave out. With every
// tool off, each built-in it has by name: never `*`, which would take the MCP servers' tools (kothar_*) as well.
function openCodeTools({ tools, noTools }: Pick<SessionOptions, 'tools' | 'noTools'>): Record<string, boolean> {
  if (noTools) return Object.fromEntries([...OPENCODE_TOOLS.map((tool) => tool.name), ...EXPERIMENTAL].map((name) => [name, false]))
  const startsOff = OPENCODE_TOOLS.filter((tool) => tool.on === false).map((tool) => tool.name)
  return Object.fromEntries([
    ...(tools?.on ?? []).filter((name) => startsOff.includes(name)).map((name) => [name, true]),
    ...(tools?.off ?? TOOLS_OFF).map((name) => [name, false]),
  ])
}

// The provider's error once OpenCode logs it: a usage cap, a rate limit or an exhausted quota.
const LIMIT_ERROR = /usage limit|rate[_ ]?limit|\b429\b|too many requests|quota|resource[_ ]exhausted/i
// The log lines that carry a model call's error: each failed attempt ("stream error") and the turn's last ("process").
const ERROR_LINE = /\blevel=ERROR\b.*\bmessage=(?:"stream error"|process\b)/
const ERROR_FIELD = /\berror(?:\.error)?="((?:[^"\\]|\\.)*)"/

// The agent `complete` runs: the system prompt in place of OpenCode's, no tools.
const COMPLETE_AGENT = 'kothar-complete'

// Each run gets its own config, data and state folders, made on the machine that runs OpenCode, with Kothar's
// config and instructions (the global AGENTS.md of that config folder) and the account's login linked in. Commands
// and MCP servers OpenCode starts get the user's own XDG folders and shell back (RESTORE), so `gh`, git and the rest
// still find their config. Instructions too long to pass stay in Kothar's file (launch-files.ts), linked as AGENTS.md.
const LAUNCH = `${PUT}
dir=$(mktemp -d "\${TMPDIR:-/tmp}/kothar-opencode.XXXXXX") || exit
trap 'rm -rf "$dir"' EXIT
trap 'exit 143' HUP INT TERM
mkdir -p "$dir/config/opencode" "$dir/data/opencode" "$dir/state" "$dir/bin" || exit
auth=\${KOTHAR_OPENCODE_AUTH:-\${XDG_DATA_HOME:-$HOME/.local/share}/opencode/auth.json}
{ [ -f "$auth" ] || [ -n "$KOTHAR_OPENCODE_SIGNIN" ]; } && ln -s "$auth" "$dir/data/opencode/auth.json"
[ -z "$KOTHAR_OPENCODE_LOCAL_KEY" ] || ln -s "$KOTHAR_OPENCODE_LOCAL_KEY" "$dir/config/opencode/local-key"
put "$KOTHAR_OPENCODE_CONFIG" "$KOTHAR_OPENCODE_CONFIG_FILE" > "$dir/config/opencode/opencode.json"
if [ -n "$KOTHAR_OPENCODE_INSTRUCTIONS_FILE" ]; then ln -s "$KOTHAR_OPENCODE_INSTRUCTIONS_FILE" "$dir/config/opencode/AGENTS.md" || exit; else printf %s "$KOTHAR_OPENCODE_INSTRUCTIONS" > "$dir/config/opencode/AGENTS.md"; fi
printf %s "$KOTHAR_OPENCODE_RESTORE" > "$dir/restore.sh"
shell=\${SHELL:-/bin/sh}
printf '#!/bin/sh\\n. "%s/restore.sh"\\nexec "$SHELL" "$@"\\n' "$dir" > "$dir/bin/\${shell##*/}"
chmod +x "$dir/bin/\${shell##*/}"
[ -n "\${XDG_CONFIG_HOME+x}" ] && export KOTHAR_XDG_CONFIG_HOME="$XDG_CONFIG_HOME"
[ -n "\${XDG_DATA_HOME+x}" ] && export KOTHAR_XDG_DATA_HOME="$XDG_DATA_HOME"
[ -n "\${XDG_STATE_HOME+x}" ] && export KOTHAR_XDG_STATE_HOME="$XDG_STATE_HOME"
export KOTHAR_SHELL="$shell" KOTHAR_OPENCODE_DIR="$dir"
merge=$KOTHAR_OPENCODE_MERGE
unset KOTHAR_OPENCODE_AUTH KOTHAR_OPENCODE_CONFIG KOTHAR_OPENCODE_CONFIG_FILE KOTHAR_OPENCODE_INSTRUCTIONS KOTHAR_OPENCODE_INSTRUCTIONS_FILE KOTHAR_OPENCODE_LOCAL_KEY KOTHAR_OPENCODE_RESTORE KOTHAR_OPENCODE_MERGE KOTHAR_OPENCODE_SIGNIN
export XDG_CONFIG_HOME="$dir/config" XDG_DATA_HOME="$dir/data" XDG_STATE_HOME="$dir/state" SHELL="$dir/bin/\${shell##*/}"
if [ -n "$merge" ]; then opencode "$@" 2>&1; else opencode "$@"; fi`

// Puts back what LAUNCH moved: each XDG folder as the user had it (unset if it was), and the user's shell.
const XDG = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']
const RESTORE = [
  ...XDG.map((name) => `if [ -n "\${KOTHAR_${name}+x}" ]; then export ${name}="$KOTHAR_${name}"; else unset ${name}; fi`),
  'export SHELL="$KOTHAR_SHELL"',
  `unset ${XDG.map((name) => `KOTHAR_${name}`).join(' ')} KOTHAR_SHELL`,
  '',
].join('\n')

// Runs an MCP server OpenCode starts with the user's folders back; the folder comes from OpenCode's environment.
const RESTORED_SERVER = '. "$KOTHAR_OPENCODE_DIR/restore.sh" && exec "$@"'

const accountAuthFile = (accountDir: string) => join(accountDir, 'auth.json')
const authFile = (user: UserEnv, accountDir?: string) =>
  accountDir
    ? accountAuthFile(accountDir)
    : join(user.env.XDG_DATA_HOME ?? join(user.home, '.local', 'share'), 'opencode', 'auth.json')

// OpenCode refreshes an OAuth login by writing auth.json in place, through the link.
const jailed = (user: UserEnv, sandbox: Sandbox, accountDir?: string): Sandbox => ({
  ...sandbox,
  writable: [...sandbox.writable, authFile(user, accountDir)],
})

// files: where text too long to pass goes; every launch that can carry such text gives one.
type LaunchOptions = { files?: LaunchFiles; instructions?: string; accountDir?: string; merge?: boolean; signIn?: boolean }
function launch(config: object, { files = openLaunchFiles(), instructions = '', accountDir, merge = false, signIn = false }: LaunchOptions) {
  return {
    ...files.env('KOTHAR_OPENCODE_CONFIG', JSON.stringify({ $schema: 'https://opencode.ai/config.json', ...config })),
    ...files.env('KOTHAR_OPENCODE_INSTRUCTIONS', instructions),
    KOTHAR_OPENCODE_RESTORE: RESTORE,
    ...(accountDir && { KOTHAR_OPENCODE_AUTH: accountAuthFile(accountDir) }),
    ...(merge && { KOTHAR_OPENCODE_MERGE: '1' }),
    // A sign-in links the account's auth.json before it exists, so OpenCode writes the new login there.
    ...(signIn && { KOTHAR_OPENCODE_SIGNIN: '1' }),
    ...CLEAN_ENV,
  }
}

const BASE_CONFIG = { autoupdate: false, share: 'disabled', snapshot: false, plugin: [] }

// Local models (Settings → Accounts → Local models) run through a provider of Kothar's own in each run's config, OpenCode's
// way for any OpenAI-compatible server. Each model says how long its context is, so OpenCode shortens the chat before the
// server would cut its start off. The key isn't in the config or the environment: OpenCode reads it from Kothar's file,
// linked beside the config (LAUNCH), as it does auth.json.
export const LOCAL_PROVIDER = 'kothar-local'
const LOCAL_OUTPUT_TOKENS = 8192
const localConfig = (local?: LocalModels) =>
  local && {
    provider: {
      [LOCAL_PROVIDER]: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Local models',
        options: { baseURL: `${local.url}/v1`, ...(local.keyFile && { apiKey: '{file:./local-key}' }) },
        models: Object.fromEntries(
          local.models.map(({ id, context, tools }) => [
            id,
            { name: id, tool_call: tools, limit: { context, output: Math.min(LOCAL_OUTPUT_TOKENS, Math.floor(context / 4)) } },
          ]),
        ),
      },
    },
  }

// OpenCode's requests go through the user's proxy, if one is set. The local server's never do: prompts and key are for it
// alone.
const PROXIES = ['http_proxy', 'https_proxy', 'all_proxy'].flatMap((name) => [name, name.toUpperCase()])
function localEnv(user: UserEnv, local?: LocalModels): Record<string, string> {
  if (!local) return {}
  const key = local.keyFile && { KOTHAR_OPENCODE_LOCAL_KEY: local.keyFile }
  if (!PROXIES.some((name) => user.env[name])) return { ...key }
  const { hostname } = new URL(local.url)
  // 127.0.0.1 too: OpenCode talks to itself there, and a run whose proxy catches that never starts.
  const direct = [user.env.NO_PROXY, user.env.no_proxy, '127.0.0.1', hostname, hostname.replace(/^\[|\]$/g, '')]
  const list = [...new Set(direct.filter(Boolean))].join(',')
  return { ...key, NO_PROXY: list, no_proxy: list }
}

// What went wrong on a local model, in words that say what to do. Its errors have no kind (LOCAL_ERRORS): a key the local
// server refuses doesn't expire the account in use, and a server that isn't running isn't Kothar being offline.
const LOCAL_ERRORS: EngineErrors = { notNetwork: /[^]/ }
const isLocal = (model?: string) => model?.startsWith(`${LOCAL_PROVIDER}/`) === true
const UNREACHABLE = /unable to connect|ECONNREFUSED|ConnectionRefused|FailedToOpenSocket|fetch failed/i
function localError(error: string, { url }: LocalModels): string {
  if (/does not support tools/i.test(error)) return "This model can't call tools, which agents need to read and edit files. Pick another model."
  if (UNREACHABLE.test(error)) return `Can't reach your local model server at ${new URL(url).host}. Is it running?`
  if (/\b401\b|\b403\b|unauthorized|forbidden|invalid (?:api[ _-]?)?key/i.test(error)) return 'Your local model server turned down the key. Change it in Settings → Engines, under Local models.'
  return error
}

// OpenCode names an MCP server's tools <server>_<tool>, with anything but letters, digits, _ and - made _.
const toolPrefix = (server: string) => server.replace(/[^a-zA-Z0-9_-]/g, '_') + '_'

const stringIn = (input: any, keys: string[] | undefined) =>
  keys?.map((key) => input?.[key]).find((value): value is string => typeof value === 'string')

// What an edit call changes, from OpenCode's input, for when ACP's content has no diff: an edit's old and new strings
// (a part of the file, so no line numbers), a write's whole text, or the patch its permission request shows.
export function diffsOfInput(path: string, input: any): EditDiff[] | undefined {
  const text = (key: string) => (typeof input?.[key] === 'string' ? (input[key] as string) : undefined)
  if (text('newString') !== undefined) return changed([diffOfTexts(path, text('oldString'), text('newString'))])
  if (text('content') !== undefined) return changed([diffOfTexts(path, undefined, text('content'), { numbered: true })])
  const patch = text('diff')
  return patch === undefined ? undefined : changed([diffOfPatch(path, patch)])
}

function toolOf(servers: string[]) {
  return (call: AcpToolCall) => {
    const name = call.firstTitle ?? call.title ?? 'tool'
    const kind: ToolKind = servers.some((s) => name.startsWith(toolPrefix(s)))
      ? 'mcp'
      : (KINDS[name] ?? kindOfAcp(call.kind))
    const input = call.rawInput ?? {}
    const picked = stringIn(input, SUMMARY_FIELDS[kind])
    const summary = (picked ?? (Object.keys(input).length ? JSON.stringify(input) : (call.title ?? name)))
      .replace(/\s+/g, ' ')
      .trim()
    const named = stringIn(input, ['filePath', 'filepath', 'path']) ?? call.locations[0]
    const path = kind === 'edit' || kind === 'read' || kind === 'search' ? named : undefined
    const command = kind === 'shell' ? stringIn(input, ['command']) : undefined
    const diffs = kind === 'edit' && path !== undefined ? diffsOfInput(path, input) : undefined
    return { name, kind, summary, ...(path !== undefined && { path }), ...(command !== undefined && { command }), ...(diffs && { diffs }) }
  }
}

// OpenCode sends a call first with only its folder as input, then again once the model has written it.
const hasInput = (call: AcpToolCall) => Object.keys(call.rawInput ?? {}).some((key) => key !== 'cwd')

const unescape = (text: string) => text.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c))
const errorOfLine = (line: string) => {
  if (!ERROR_LINE.test(line)) return undefined
  const found = line.match(ERROR_FIELD)?.[1]
  return found && unescape(found).replace(/^AI_\w+Error: /, '').trim()
}

// The models OpenCode offers, from `opencode models --verbose`: each id on a line, then its JSON.
export function parseModels(stdout: string) {
  const models: { id: string; variants: string[] }[] = []
  let id: string | undefined
  let json = ''
  const flush = () => {
    if (id === undefined) return
    try {
      const info = JSON.parse(json)
      models.push({ id, variants: Object.keys(info?.variants ?? {}) })
    } catch {
      models.push({ id, variants: [] })
    }
  }
  for (const line of stdout.split('\n')) {
    if (/^[^\s{}"[\]]+\/\S+$/.test(line)) {
      flush()
      id = line.trim()
      json = ''
    } else if (id !== undefined) json += line + '\n'
  }
  flush()
  return models
}

// Accounts. OpenCode keeps every provider's login in one auth.json; a Kothar account is an auth.json of its own, in
// the account's folder, linked into each run. `opencode auth login -p <provider> [-m <method>]` adds a login to it,
// reading the key or code from stdin.

// oxlint-disable-next-line no-control-regex -- strips terminal escape codes on purpose
const ANSI = /\x1b\[[0-9;?]*[a-zA-Z]/g
const strip = (text: string) => text.replace(ANSI, '').replace(/\r/g, '')

// The key OpenCode takes for any provider without a sign-in of its own; its prompt needs no method.
const API_KEY: AccountMethod = { id: 'api', label: 'API key', kind: 'apiKey' }
const login = (id: string, label: string): AccountMethod => ({ id, label, kind: 'login' })
// One whose page sends the browser back to localhost, where OpenCode waits, rather than taking a code.
const browserLogin = (id: string, label: string): AccountMethod => ({ ...login(id, label), localSignIn: true })
const key = (id: string): AccountMethod => ({ id, label: 'API key', kind: 'apiKey' })

// The providers with sign-ins built into OpenCode (1.17), by the method labels `-m` takes.
const PROVIDER_METHODS: Record<string, AccountMethod[]> = {
  openai: [
    browserLogin('ChatGPT Pro/Plus (browser)', 'ChatGPT Plus or Pro'),
    login('ChatGPT Pro/Plus (headless)', 'ChatGPT Plus or Pro, with a code'),
    key('Manually enter API Key'),
  ],
  'github-copilot': [login('Login with GitHub Copilot', 'GitHub Copilot, with a code')],
  poe: [browserLogin('Login with Poe (browser)', 'Poe'), key('Manually enter API Key')],
  xai: [
    browserLogin('xAI Grok OAuth (SuperGrok Subscription)', 'SuperGrok'),
    login('xAI Grok OAuth (Headless / Remote / VPS)', 'SuperGrok, with a code'),
    key('Manually enter API Key'),
  ],
  digitalocean: [browserLogin('Login with DigitalOcean', 'DigitalOcean'), key('Paste Model Access Key')],
}

// Providers whose sign-in asks for more than a key (an account, resource or instance id), or that take only cloud
// credentials from the environment: Kothar's dialog can't answer those.
const UNOFFERED = new Set([
  'azure',
  'cloudflare-ai-gateway',
  'cloudflare-workers-ai',
  'gitlab',
  'snowflake-cortex',
  'google-vertex',
  'google-vertex-anthropic',
])

// Listed first, in this order; also the list when OpenCode's models.dev cache isn't there yet.
const POPULAR: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'github-copilot': 'GitHub Copilot',
  google: 'Google',
  openrouter: 'OpenRouter',
  xai: 'xAI',
  opencode: 'OpenCode Zen',
  groq: 'Groq',
  deepseek: 'DeepSeek',
  mistral: 'Mistral',
}

// The providers OpenCode knows, from its models.dev cache (`{ <id>: { name, ... } }`).
export function parseProviders(json: string): AccountProvider[] {
  let data: Record<string, { name?: unknown }> = {}
  try {
    data = JSON.parse(json) ?? {}
  } catch {}
  const names = new Map(Object.entries(POPULAR))
  for (const [id, info] of Object.entries(data)) {
    if (!names.has(id)) names.set(id, typeof info?.name === 'string' && info.name.trim() ? info.name.trim() : id)
  }
  const popular = Object.keys(POPULAR)
  return [...names]
    .filter(([id]) => !UNOFFERED.has(id))
    .map(([id, name]) => ({
      id,
      name,
      group: popular.includes(id) ? 'Popular' : 'All providers',
      methods: PROVIDER_METHODS[id] ?? [API_KEY],
    }))
    .sort((a, b) => {
      const rank = (p: AccountProvider) => (popular.includes(p.id) ? popular.indexOf(p.id) : popular.length)
      return rank(a) - rank(b) || a.name.localeCompare(b.name)
    })
}

const MODELS_CACHE = 'cat "${XDG_CACHE_HOME:-$HOME/.cache}/opencode/models.json"'

// `-m` only for providers with sign-ins of their own; the rest ask for a key straight away.
const loginArgs = (provider: string, method: string) => [
  'opencode',
  'auth',
  'login',
  '--provider',
  provider,
  ...(method === API_KEY.id ? [] : ['--method', method]),
  ...CLEAN_ARGS,
]

// `opencode auth list`: a line per saved login, `● <provider name> <api|oauth|wellknown>`, then any found in the
// environment, which aren't the account's.
export function parseCredentials(stdout: string) {
  const found: { name: string; type: string }[] = []
  for (const line of strip(stdout).split('\n')) {
    if (/environment/i.test(line) && found.length) break
    const match = line.match(/^\s*[●•]\s+(.+?)\s+(api|oauth|wellknown)\s*$/)
    if (match) found.push({ name: match[1]!, type: match[2]! })
  }
  return found
}

async function authStatus(machine: Machine, accountDir?: string): Promise<AccountStatus> {
  const env = launch(BASE_CONFIG, { accountDir })
  const listed = await machine.run('/bin/sh', ['-c', LAUNCH, 'opencode', 'auth', 'list', ...CLEAN_ARGS], { cwd: '/', env })
  if (listed.code !== 0) return { signedIn: false }
  const found = parseCredentials(listed.stdout)
  if (!found.length) return { signedIn: false }
  const [only] = found
  const label =
    found.length === 1 && only
      ? `${only.name} ${only.type === 'api' ? 'API key' : 'sign-in'}`
      : found.map((c) => c.name).join(', ')
  return { signedIn: true, label }
}

const LOGIN_URL = /Go to:\s*(https?:\/\/\S+)/
const LOGIN_CODE = /Enter code:\s*(\S+)/
const LOGIN_DONE = /Login successful/
const LOGIN_FAILED = /(Failed to authorize[^\n]*|Unknown (?:method|provider)[^\n]*)/
// GitHub Copilot asks GitHub.com or Enterprise first; Enter takes GitHub.com.
const DEPLOYMENT_PROMPT = /Select GitHub deployment type/
const OUTPUT_TAIL_CHARS = 8000

export function createOpencode(user: UserEnv = processUserEnv()): Adapter {
  return {
    id: 'opencode',
    name: 'OpenCode',
    install: 'npm install -g opencode-ai',
    about: 'Works with many AI providers. Some models are free.',
    needs: { name: 'Node.js', url: 'https://nodejs.org' },
    update: 'opencode upgrade',
    imageInput: true,
    kotharMcp: true,
    tools: OPENCODE_TOOLS,
    localModels: { modelId: (id) => `${LOCAL_PROVIDER}/${id}` },

    async detect(machine) {
      const options = { cwd: '/' }
      const version = await machine.run('opencode', ['--version'], options).catch(() => null)
      if (version?.code !== 0) return { installed: false, signedIn: false }
      const env = launch(BASE_CONFIG, {})
      const listed = await machine
        .run('/bin/sh', ['-c', LAUNCH, 'opencode', 'models', '--verbose', ...CLEAN_ARGS], { ...options, env })
        .catch(() => null)
      const found = listed?.code === 0 ? parseModels(listed.stdout) : []
      const thinking = [...THINKING_LEVELS]
      const modelThinking: Record<string, ThinkingLevel[]> = {}
      for (const { id, variants } of found) {
        const levels = levelsOfEfforts(variants)
        if (levels.join() !== thinking.join()) modelThinking[id] = levels
      }
      const models = found.map((m) => m.id)
      return {
        installed: true,
        // OpenCode offers some models with no sign-in; it can run whenever it lists one.
        signedIn: models.length > 0,
        detail: version.stdout.trim(),
        models,
        thinking,
        ...(Object.keys(modelThinking).length && { modelThinking }),
      }
    },

    accounts: {
      status: authStatus,

      async providers(machine) {
        const cached = await machine.run('/bin/sh', ['-c', MODELS_CACHE], { cwd: '/' }).catch(() => null)
        return parseProviders(cached?.code === 0 ? cached.stdout : '')
      },

      // A browser or device sign-in: OpenCode prints the link ("Go to:"), maybe a code to type in, then waits for the
      // provider (or for a pasted code) and saves the login through the linked auth.json.
      login(machine, accountDir, emit, choice) {
        const { provider, method } = choice ?? { provider: 'openai', method: 'ChatGPT Pro/Plus (browser)' }
        const env = launch(BASE_CONFIG, { accountDir, merge: true, signIn: true })
        const proc = machine.spawn('/bin/sh', ['-c', LAUNCH, ...loginArgs(provider, method)], { cwd: accountDir ?? '/', env })
        let output = ''
        let sent = ''
        let answered = false
        proc.onStdout((chunk) => {
          output = (output + chunk).slice(-OUTPUT_TAIL_CHARS)
          const text = strip(output)
          if (!answered && DEPLOYMENT_PROMPT.test(text)) {
            answered = true
            proc.write('\r')
          }
          const url = text.match(LOGIN_URL)?.[1]
          const userCode = text.match(LOGIN_CODE)?.[1]
          const key = `${url} ${userCode}`
          if (!url || key === sent) return
          sent = key
          // The provider's page finishes the sign-in (a redirect or a device code typed in there); nothing comes back to
          // paste.
          emit({ type: 'url', url, noCode: true, ...(userCode && { userCode }) })
        })
        proc.onExit((code, stderrTail) => {
          const text = strip(output + stderrTail)
          if (code === 0 && LOGIN_DONE.test(text)) return emit({ type: 'done' })
          const error = text.match(LOGIN_FAILED)?.[1]?.trim() ?? 'Couldn’t sign in to OpenCode. Try again.'
          emit({ type: 'failed', error })
        })
        return { submitCode: (code) => proc.write(code.trim() + '\r'), cancel: () => proc.kill() }
      },

      // Without a provider picked, it's ChatGPT's browser sign-in (login above).
      localSignIn: true,

      // The account's auth.json goes with its folder.
      logout: async () => {},

      // The key goes in on stdin, never in arguments.
      async addApiKey(machine, accountDir, key, choice) {
        const { provider, method } = choice ?? { provider: 'anthropic', method: API_KEY.id }
        const env = launch(BASE_CONFIG, { accountDir, merge: true, signIn: true })
        const args = ['-c', LAUNCH, ...loginArgs(provider, method)]
        const options = { cwd: accountDir, env, input: key + '\r', timeoutMs: 60_000 }
        const { code, stdout } = await machine.run('/bin/sh', args, options)
        const text = strip(stdout)
        const failed = text.match(LOGIN_FAILED)?.[1]
        if (code !== 0 || failed) throw new Error(failed?.trim() ?? engineEnded('OpenCode', code))
      },
    },

    async complete(machine, { cwd, system, prompt, schema, model, timeoutMs, accountDir, sandbox, localModels }) {
      const local = isLocal(model) ? localModels : undefined
      const agent = { mode: 'primary', prompt: withSchema(system, schema), tools: { '*': false } }
      const files = openLaunchFiles()
      const config = { ...BASE_CONFIG, agent: { title: { disable: true }, [COMPLETE_AGENT]: agent }, ...localConfig(local) }
      const env = { ...launch(config, { files, accountDir }), ...localEnv(user, local) }
      const args = ['-c', LAUNCH, 'opencode', 'run', ...CLEAN_ARGS, '--format', 'json', '--agent', COMPLETE_AGENT]
      args.push('--model', model)
      const options = { cwd, env, input: prompt, timeoutMs, ...(sandbox && { sandbox: jailed(user, sandbox, accountDir) }) }
      const { code, stdout, stderr } = await files.run(machine, '/bin/sh', args, options)
      const texts: string[] = []
      let error: string | undefined
      for (const line of stdout.split('\n')) {
        let event: any
        try {
          event = JSON.parse(line)
        } catch {
          continue
        }
        if (event.type === 'text' && typeof event.part?.text === 'string') texts.push(event.part.text)
        if (event.type === 'error') error ??= event.error?.data?.message || event.error?.name || 'OpenCode failed'
      }
      if (error) throw new Error(local ? localError(error, local) : error)
      if (code !== 0) throw new Error(stderr.trim() || engineEnded('OpenCode', code))
      return texts.join('')
    },

    start(machine, options, emit) {
      const { cwd, instructions, accountDir, kotharMcp, mcpServers = [], extraDirs = [], model, thinking, sandbox } =
        options
      // Only a chat on a local model hears of the server: the others have no use for its address or key.
      const local = isLocal(model) ? options.localModels : undefined
      const servers: AcpMcpServer[] = []
      if (kotharMcp) servers.push(acpKotharServer(kotharMcp))
      for (const server of mcpServers) {
        const restored = { ...server, command: '/bin/sh', args: ['-c', RESTORED_SERVER, server.name, server.command, ...(server.args ?? [])] }
        servers.push(acpStdioServer(restored))
      }
      // Edits, commands, fetches and the extension servers' tools ask; Kothar answers or asks the user. A read-only turn
      // has OpenCode refuse edits itself.
      const permission: Record<string, unknown> = {
        edit: options.readOnly ? 'deny' : 'ask',
        bash: 'ask',
        webfetch: 'ask',
        websearch: 'ask',
        external_directory: Object.fromEntries([
          ['*', 'ask'],
          ...extraDirs.flatMap((dir) => [
            [dir, 'allow'],
            [join(dir, '*'), 'allow'],
          ]),
        ]),
      }
      for (const server of mcpServers) permission[`${toolPrefix(server.name)}*`] = server.allowTools ? 'allow' : 'ask'
      const config = {
        ...BASE_CONFIG,
        tools: openCodeTools(options),
        agent: { title: { disable: true } },
        permission,
        experimental: { mcp_timeout: MCP_CALL_TIMEOUT_S * 1000 },
        ...localConfig(local),
      }
      const text = withFolders(instructions, extraDirs)
      const files = openLaunchFiles(kotharMcp?.dir)
      const env = { ...launch(config, { files, instructions: text, accountDir, merge: true }), ...localEnv(user, local) }
      const args = ['-c', LAUNCH, 'opencode', ...LOG_ARGS, 'acp', ...CLEAN_ARGS, '--cwd', cwd]
      const proc = files.spawn(machine, '/bin/sh', args, { cwd, env, ...(sandbox && { sandbox: jailed(user, sandbox, accountDir) }) })

      // The latest model-call error this turn with nothing heard since: OpenCode ends such a turn as if it had finished.
      let lastError: string | undefined
      const names = [...(kotharMcp ? ['kothar'] : []), ...mcpServers.map((s) => s.name)]
      const tool = toolOf(names)
      return startAcpSession(
        proc,
        { cwd, mcpServers: servers, ...(model && { model }), ...(thinking && { thinking }), name: 'OpenCode' },
        {
          tool: (call) => {
            lastError = undefined
            return tool(call)
          },
          hasInput,
          turnStarted: () => (lastError = undefined),
          line(line, turn) {
            const error = errorOfLine(line)
            if (!error || !turn.running) return
            lastError = local ? localError(error, local) : error
            // OpenCode would retry forever, saying nothing, while the user's own server is off.
            if (local && UNREACHABLE.test(error)) turn.fail(localError(error, local))
            if (!local && LIMIT_ERROR.test(error)) turn.limit(error)
          },
          turnError: () => lastError,
          errors: local ? LOCAL_ERRORS : OPENCODE_ERRORS,
        },
        (event) => {
          if (event.type === 'text.delta' || event.type === 'thinking.delta') lastError = undefined
          emit(event)
        },
      )
    },
  }
}

export const opencode = createOpencode()
