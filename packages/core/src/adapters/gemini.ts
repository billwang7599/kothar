import { join } from 'node:path'
import type {
  AccountStatus,
  Adapter,
  EngineEvent,
  EngineStatus,
  EngineToolSpec,
  Machine,
  Sandbox,
  SessionOptions,
  ToolKind,
} from '../shared.ts'
import {
  acpStdioServer,
  kindOfAcp,
  probeAcp,
  startAcpSession,
  type AcpMcpServer,
  type AcpProbe,
  type AcpToolCall,
} from './acp.ts'
import type { EngineErrors } from './error-kind.ts'
import { processUserEnv, type UserEnv } from './user-env.ts'

// Gemini CLI (github.com/google-gemini/gemini-cli) runs as `gemini --acp`: the Agent Client Protocol over stdio (acp.ts).
// What Gemini CLI 0.35 does over ACP, read from its source (dist/src/acp/acpClient.js):
// - session/new takes Kothar's MCP servers, stdio and HTTP, and merges them into the settings' own.
// - It asks before edits, commands and MCP tools with session/request_permission (allow_once / reject_once, plus
//   allow_always, which Kothar never picks). ACP mode counts as interactive, so nothing is left out for want of a prompt.
// - Models come in session/new's older `models` state (availableModels, set with session/set_model); there's no
//   thought_level option, so Kothar can't pick a thinking level.
// - A tool call carries no name and no input: only a title (the call's description: a shell call's command, an MCP
//   call's arguments as JSON), its ACP kind and the files it touches. Its id is `<tool name>-<ms>` when the model gave
//   the call no id of its own, which is where Kothar reads the tool's name from (TOOL_ID).
// - session/prompt gives no token usage, and a 429 from the API comes back as the prompt's error "Rate limit exceeded".
// - A prompt that starts with / or $ runs Gemini's own slash command instead of reaching the model.
//
// Starting clean (design rule 8): each run gets a Gemini home of its own (GEMINI_CLI_HOME, read only by Gemini; the
// commands it runs keep the user's HOME), so none of ~/.gemini's settings, extensions, skills, hooks, commands,
// policies, GEMINI.md or saved chats load, and nothing Gemini records outlives the run. Only the login is linked in.
// Kothar's settings go in as Gemini's system settings (GEMINI_CLI_SYSTEM_SETTINGS_PATH), which outrank a project's own
// .gemini/settings.json: context files are read only by a name no project uses (CONTEXT_FILE), hooks, skills, update
// checks and usage statistics are off, and only Kothar's MCP servers connect (mcp.allowed). That path replaces any
// system settings an admin put in /Library/Application Support/GeminiCli. A project's .gemini/policies still load
// (Gemini's workspace tier), and can only make Gemini ask less; Kothar's sandbox applies either way.
//
// Instructions: Gemini has no appended system prompt, only GEMINI_SYSTEM_MD, which replaces its own. So Kothar's
// instructions go in as the run's global context file (<home>/.gemini/<CONTEXT_FILE>), which Gemini adds to the end of
// its system prompt as memory.
//
// The login: Google sign-in tokens are in the macOS keychain (service gemini-cli-oauth), or in ~/.gemini's
// gemini-credentials.json (encrypted) or oauth_creds.json (older versions) where there's no keychain; those files are
// linked in. Which way the user signs in (security.auth.selectedType in ~/.gemini/settings.json) is copied; without
// one, Gemini uses GEMINI_API_KEY. Vertex AI and API keys come from the environment as Gemini reads them.
//
// API-key accounts (Settings → Engines → Accounts → Add API key): Google stopped taking Gemini CLI's personal Google
// sign-in (selectedType oauth-personal: "This client is no longer supported for Gemini Code Assist for individuals…
// migrate to Antigravity"), so a key from AI Studio is how a personal account keeps using Gemini CLI. The core keeps
// the key (accounts.ts, an api-key file) and hands it to each run, which gets it as GEMINI_API_KEY and, in Kothar's
// system settings, selectedType gemini-api-key (API_KEY_AUTH). System settings outrank ~/.gemini's, so the copied
// oauth-personal can't win over the key. With no key account active (the Default account), the user's own sign-in,
// Vertex AI or environment key is used as before. Kothar can't run Google's sign-in itself, so Gemini offers no
// "Sign in…" for new accounts, only keys.

export const GEMINI_ERRORS: EngineErrors = {
  // Gemini's and Google's words for a used-up quota: a Google sign-in's ("You have exhausted your capacity on this
  // model"), an API key's ("You exceeded your current quota", RESOURCE_EXHAUSTED).
  limit: /exhausted your capacity|exceeded your current quota|quota exceeded|resource[_ ]exhausted/i,
  // A refused sign-in is neither a limit nor the connection: it's for the user to fix (AUTH_HINT), not to wait out.
  notLimit: /no longer supported for gemini code assist|migrate to antigravity/i,
  notNetwork: /no longer supported for gemini code assist|migrate to antigravity/i,
}

// What Kothar calls the run's context file: a name no project's files go by, so no GEMINI.md, AGENTS.md or the like loads.
export const CONTEXT_FILE = 'KOTHAR-GEMINI-INSTRUCTIONS.md'

// Gemini CLI's built-in tools (0.35). Off by default: its memory (it would write to the run's own home, gone after
// it), its todos and plan mode (Kothar has its own), its skills, and its question tool, which ACP can't bring to Kothar.
export const GEMINI_TOOLS: EngineToolSpec[] = [
  { name: 'run_shell_command', capability: 'shell', group: 'core' },
  { name: 'replace', capability: 'edit', group: 'core' },
  { name: 'write_file', capability: 'edit', group: 'core' },
  { name: 'read_file', capability: 'read', group: 'core' },
  { name: 'read_many_files', capability: 'read', group: 'core' },
  { name: 'list_directory', capability: 'read', group: 'core' },
  { name: 'glob', capability: 'search', group: 'core' },
  { name: 'grep_search', capability: 'search', group: 'core' },
  { name: 'web_fetch', capability: 'web', group: 'core' },
  { name: 'google_web_search', capability: 'web', group: 'core' },
  { name: 'get_internal_docs', group: 'core' },
  { name: 'save_memory', group: 'replaced', on: false },
  { name: 'write_todos', capability: 'todos', group: 'replaced' },
  { name: 'enter_plan_mode', capability: 'plan-mode', group: 'replaced' },
  { name: 'exit_plan_mode', capability: 'plan-mode', group: 'replaced' },
  { name: 'activate_skill', capability: 'skills', group: 'replaced', on: false },
  { name: 'ask_user', capability: 'questions', group: 'outside' },
]

// Without tool choices from the core (tests, one-off callers): the ones Kothar keeps off.
const TOOLS_OFF = ['save_memory', 'activate_skill', 'ask_user']

/** The built-in tools a session leaves out (Gemini's tools.exclude). */
export function excludedTools({ tools, noTools }: Pick<SessionOptions, 'tools' | 'noTools'>): string[] {
  if (noTools) return GEMINI_TOOLS.map((tool) => tool.name)
  return tools?.off ?? TOOLS_OFF
}

// The models Gemini CLI 0.35 takes with -m, when it can't be asked (not signed in yet): its two Auto choices, then each
// model. Signed in, detection lists what the account's session offers (preview models only where the account has them).
export const GEMINI_MODELS = [
  'auto-gemini-3',
  'auto-gemini-2.5',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]

const PROBE_TIMEOUT_MS = 30_000

// Gemini CLI 0.35's name for signing in with a Gemini API key (AuthType.USE_GEMINI in gemini-cli-core's
// dist/src/core/contentGenerator.js), a value of security.auth.selectedType.
export const API_KEY_AUTH = 'gemini-api-key'

// What to do when Gemini won't sign in, added to its own words.
export const AUTH_HINT =
  'Add a Gemini API key from aistudio.google.com/apikey in Settings → Engines → Accounts, or use Antigravity CLI ' +
  'for a personal Google account.'

// Gemini's and Google's words for a sign-in that doesn't work: Google refusing a personal account's sign-in, ACP's
// "Authentication required", a missing or rejected key (acpClient.js, auth.js, validateNonInterActiveAuth.js), no
// sign-in chosen at all.
const AUTH_TROUBLE = new RegExp(
  [
    'no longer supported for gemini code assist|migrate to antigravity|authentication required',
    'api key (?:is )?(?:missing|not valid|invalid|not configured)|api_key_invalid',
    'you must specify the gemini_api_key|please set an auth method',
  ].join('|'),
  'i',
)

/** Gemini's error, with what to do when it's about signing in. */
export const withAuthHint = (error: string) =>
  AUTH_TROUBLE.test(error) && !error.includes('aistudio.google.com') ? `${error.trim()} ${AUTH_HINT}` : error

// The run's own Gemini home and system settings, made on the machine that runs Gemini, with the user's login linked
// in. Arguments go to gemini; KOTHAR_GEMINI_* carry what goes in the files (on the environment, never in `ps`).
export const LAUNCH = `dir=$(mktemp -d "\${TMPDIR:-/tmp}/kothar-gemini.XXXXXX") || exit
trap 'rm -rf "$dir"' EXIT
trap 'exit 143' HUP INT TERM
user=\${GEMINI_CLI_HOME:-$HOME}/.gemini
mkdir -p "$dir/.gemini" || exit
for file in oauth_creds.json gemini-credentials.json google_accounts.json installation_id; do
  [ -e "$user/$file" ] && ln -s "$user/$file" "$dir/.gemini/$file"
done
auth=$(sed -n 's/.*"selectedType"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' "$user/settings.json" 2>/dev/null | head -n 1)
[ -n "$auth" ] && printf '{"security":{"auth":{"selectedType":"%s"}}}' "$auth" > "$dir/.gemini/settings.json"
printf %s "$KOTHAR_GEMINI_SETTINGS" > "$dir/system-settings.json"
printf %s "$KOTHAR_GEMINI_INSTRUCTIONS" > "$dir/.gemini/${CONTEXT_FILE}"
printf %s "$KOTHAR_GEMINI_POLICY" > "$dir/kothar.toml"
if [ -n "$KOTHAR_GEMINI_SYSTEM" ]; then printf %s "$KOTHAR_GEMINI_SYSTEM" > "$dir/system.md"; export GEMINI_SYSTEM_MD="$dir/system.md"; fi
unset KOTHAR_GEMINI_SETTINGS KOTHAR_GEMINI_INSTRUCTIONS KOTHAR_GEMINI_POLICY KOTHAR_GEMINI_SYSTEM
export GEMINI_CLI_HOME="$dir" GEMINI_CLI_SYSTEM_SETTINGS_PATH="$dir/system-settings.json"
gemini --policy "$dir/kothar.toml" "$@"`

// No MCP server at all would leave mcp.allowed empty, which Gemini reads as "every server": this name matches none.
const NO_SERVER = 'kothar-none'

type SettingsOptions = { servers?: string[]; exclude?: string[]; apiKey?: boolean }

/** Kothar's system settings for a Gemini run. apiKey: it signs in with GEMINI_API_KEY, whatever ~/.gemini says. */
export function geminiSettings({ servers = [], exclude = [], apiKey = false }: SettingsOptions) {
  return {
    ...(apiKey && { security: { auth: { selectedType: API_KEY_AUTH } } }),
    general: {
      enableAutoUpdate: false,
      enableAutoUpdateNotification: false,
      checkpointing: { enabled: false },
      sessionRetention: { enabled: false },
    },
    privacy: { usageStatisticsEnabled: false },
    telemetry: { enabled: false },
    ide: { enabled: false },
    context: { fileName: CONTEXT_FILE, includeDirectories: [], loadMemoryFromIncludeDirectories: false },
    skills: { enabled: false },
    hooksConfig: { enabled: false },
    experimental: { enableAgents: false },
    // Only Kothar's servers connect. Gemini also lets their tools run without asking; POLICY asks for the ones that
    // should (tier 4.5, over mcp.allowed's 4.1).
    mcp: { allowed: servers.length ? servers : [NO_SERVER] },
    tools: { exclude },
  }
}

// A policy file (Gemini's TOML policy engine, user tier): ask before each tool of an extension's server that the user
// hasn't let run freely. Kothar's own server's tools run without asking, as on Claude Code.
export function geminiPolicy(askServers: string[]) {
  return askServers
    .map((name) => `[[rule]]\nmcpName = ${JSON.stringify(name)}\ndecision = "ask_user"\npriority = 500\n`)
    .join('\n')
}

// apiKey: an API-key account's key, for Gemini to read as GEMINI_API_KEY (on the environment, never in `ps`).
type LaunchOptions = { settings: object; instructions?: string; policy?: string; system?: string; apiKey?: string }
export const launchEnv = (options: LaunchOptions): Record<string, string> => {
  const { settings, instructions = '', policy = '', system, apiKey } = options
  return {
    ...(apiKey && { GEMINI_API_KEY: apiKey }),
    KOTHAR_GEMINI_SETTINGS: JSON.stringify(settings),
    KOTHAR_GEMINI_INSTRUCTIONS: instructions,
    KOTHAR_GEMINI_POLICY: policy,
    ...(system !== undefined && { KOTHAR_GEMINI_SYSTEM: system }),
  }
}

// Gemini refreshes a Google sign-in where it keeps it: the keychain, or the linked files in ~/.gemini.
function jailed(user: UserEnv, sandbox: Sandbox): Sandbox {
  const home = join(user.env.GEMINI_CLI_HOME ?? user.home, '.gemini')
  const files = ['oauth_creds.json', 'gemini-credentials.json', 'google_accounts.json'].map((file) => join(home, file))
  const keychain = join(user.home, 'Library', 'Keychains', 'login.keychain-db*')
  return { ...sandbox, writable: [...sandbox.writable, ...files, keychain] }
}

const KINDS: Record<string, ToolKind> = {
  run_shell_command: 'shell',
  replace: 'edit',
  write_file: 'edit',
  read_file: 'read',
  read_many_files: 'read',
  list_directory: 'read',
  glob: 'search',
  grep_search: 'search',
  web_fetch: 'fetch',
  google_web_search: 'fetch',
}

// A call's id when the model gave it none: `<tool name>-<Date.now()>`.
const TOOL_ID = /^([A-Za-z_][\w.:-]*)-\d{12,}$/
// A shell call's title: the command, then where it runs, then its description: `<command> [in <dir>] (<why>)` or
// `<command> [current working directory <dir>]`.
const SHELL_TITLE = /^([\s\S]*?) \[(?:in |current working directory )[^\]]*\](?: \([\s\S]*\))?$/

/** The command in a shell call's title. */
export const commandOfTitle = (title: string) => title.match(SHELL_TITLE)?.[1] ?? title

const parseJson = (text: string | undefined) => {
  try {
    return text ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

export function geminiToolOf(call: AcpToolCall) {
  const named = call.id.match(TOOL_ID)?.[1]
  const title = call.title ?? call.firstTitle ?? ''
  const name = named ?? (title || 'tool')
  const kind: ToolKind = named?.startsWith('mcp_') ? 'mcp' : ((named ? KINDS[named] : undefined) ?? kindOfAcp(call.kind))
  const command = kind === 'shell' ? commandOfTitle(title) : undefined
  const path = kind === 'edit' || kind === 'read' || kind === 'search' ? call.locations[0] : undefined
  const summary = (command ?? path ?? title ?? name).replace(/\s+/g, ' ').trim() || name
  return { name, kind, summary, ...(path !== undefined && { path }), ...(command !== undefined && { command }) }
}

// What Gemini's ACP sends has no input to wait for: a call is shown as soon as it's heard of.
const hasInput = () => true

/** The input Kothar shows and checks for a call, as Gemini sends none: its command or file, else an MCP call's arguments. */
export function inputOf(call: AcpToolCall): Record<string, unknown> {
  const { kind, command, path } = geminiToolOf(call)
  if (command !== undefined) return { command }
  if (path !== undefined) return { path }
  return kind === 'mcp' ? (parseJson(call.title ?? call.firstTitle) ?? {}) : {}
}

// Names a call, and gives it the input Gemini didn't (acp.ts shows and asks with the call's rawInput once this returns).
function named(call: AcpToolCall) {
  call.rawInput ??= inputOf(call)
  return geminiToolOf(call)
}

// ACP wants a stdio server's command as an absolute path.
const absolute = (command: string, args: string[]) =>
  command.startsWith('/') ? { command, args } : { command: '/usr/bin/env', args: [command, ...args] }

/** The text of `gemini --output-format json`: one JSON object, with the reply or the error. */
export function parseJsonOutput(stdout: string): { response?: string; error?: string } {
  const start = stdout.indexOf('{')
  const parsed = start < 0 ? undefined : parseJson(stdout.slice(start))
  if (!parsed) return {}
  const error = parsed.error ? String(parsed.error.message ?? parsed.error) : undefined
  return { ...(typeof parsed.response === 'string' && { response: parsed.response }), ...(error && { error }) }
}

// A turn's or session's error, with what to do when it's about signing in.
const hinted = (event: EngineEvent): EngineEvent =>
  (event.type === 'turn.completed' || event.type === 'session.ended') && event.error
    ? { ...event, error: withAuthHint(event.error) }
    : event

export function createGemini(user: UserEnv = processUserEnv()): Adapter {
  // ACP has no way to list models or check a sign-in without a session: a throwaway one, with no prompt, says both.
  // Detection and the Default account's status both ask at startup, so they share one probe while it runs.
  let probing: Promise<AcpProbe> | undefined
  const probe = (machine: Machine) => {
    if (probing) return probing
    const env = launchEnv({ settings: geminiSettings({}) })
    const cwd = user.home
    const proc = machine.spawn('/bin/sh', ['-c', LAUNCH, 'gemini', '--acp'], { cwd, env })
    probing = probeAcp(proc, cwd, PROBE_TIMEOUT_MS).finally(() => (probing = undefined))
    return probing
  }
  // Why Gemini's own sign-in can't be used, and what to do: with Gemini's reason when it gave one, such as Google no
  // longer taking a personal account's sign-in.
  const signedOutReason = (found: AcpProbe) => {
    const reason = found.error && !/^authentication required\.?$/i.test(found.error) ? found.error : undefined
    return reason ? withAuthHint(reason) : `Not signed in: run gemini in a terminal and sign in. ${AUTH_HINT}`
  }

  return {
    id: 'gemini',
    name: 'Gemini CLI',
    install: 'npm install -g @google/gemini-cli',
    imageInput: true,
    kotharMcp: true,
    tools: GEMINI_TOOLS,

    async detect(machine): Promise<EngineStatus> {
      const version = await machine.run('gemini', ['--version'], { cwd: '/' }).catch(() => null)
      if (version?.code !== 0) return { installed: false, signedIn: false }
      const detail = version.stdout.trim()
      // Gemini's own sign-in (the Default account). An active API-key account is signed in whatever this says: the UI
      // reads the active account's state over the engine's.
      const found = await probe(machine)
      const models = found.models.length ? found.models : GEMINI_MODELS
      const status: EngineStatus = {
        installed: true,
        signedIn: !found.needsAuth && !found.error,
        detail,
        models,
        defaultModel: found.current && models.includes(found.current) ? found.current : models[0],
      }
      if (found.needsAuth) return { ...status, detail: signedOutReason(found) }
      if (found.error) return { ...status, detail: `${detail}: ${withAuthHint(found.error)}` }
      return status
    },

    accounts: {
      // Only the Default account (Gemini's own sign-in) asks Gemini: the core checks a key account's saved key itself.
      async status(machine, accountDir): Promise<AccountStatus> {
        if (accountDir) return { signedIn: false }
        const found = await probe(machine)
        if (found.needsAuth) return { signedIn: false, note: signedOutReason(found) }
        return { signedIn: !found.error }
      },
      // A key account keeps nothing but its key, which the core removes with the account's folder.
      async logout() {},
      apiKeys: true,
    },

    // One reply, no tools: `gemini --output-format json` with the prompt on stdin, and Kothar's system prompt in place
    // of Gemini's (GEMINI_SYSTEM_MD).
    async complete(machine, { cwd, system, prompt, schema, model, timeoutMs, sandbox, apiKey }) {
      const text = schema
        ? `${system}\n\nReply with only JSON that matches this JSON Schema:\n${JSON.stringify(schema)}`
        : system
      const settings = geminiSettings({ exclude: GEMINI_TOOLS.map((t) => t.name), apiKey: apiKey !== undefined })
      const env = launchEnv({ settings, system: text, apiKey })
      const args = ['-c', LAUNCH, 'gemini', '--output-format', 'json', '--model', model]
      const options = { cwd, env, input: prompt, timeoutMs, ...(sandbox && { sandbox: jailed(user, sandbox) }) }
      const { code, stdout, stderr } = await machine.run('/bin/sh', args, options)
      const { response, error } = parseJsonOutput(stdout)
      if (error) throw new Error(withAuthHint(error))
      if (code !== 0 || response === undefined)
        throw new Error(withAuthHint(stderr.trim() || `Gemini CLI exited with code ${code}`))
      return response
    },

    start(machine, options, emit) {
      const { cwd, instructions, kotharMcp, mcpServers = [], extraDirs = [], model, sandbox, apiKey } = options
      const servers: AcpMcpServer[] = []
      if (kotharMcp) {
        // In session/new, on Gemini's stdin, so the token stays out of `ps`.
        const headers = [{ name: 'Authorization', value: `Bearer ${kotharMcp.token}` }]
        servers.push({ type: 'http', name: 'kothar', url: kotharMcp.url, headers })
      }
      for (const server of mcpServers) {
        servers.push(acpStdioServer({ ...server, ...absolute(server.command, server.args ?? []) }))
      }
      const names = servers.map((s) => s.name)
      const settings = geminiSettings({ servers: names, exclude: excludedTools(options), apiKey: apiKey !== undefined })
      const policy = geminiPolicy(mcpServers.filter((s) => !s.allowTools).map((s) => s.name))
      const args = ['-c', LAUNCH, 'gemini', '--acp']
      // Gemini's file tools work only in the workspace: the chat's folder and these.
      if (extraDirs.length) args.push('--include-directories', extraDirs.join(','))
      // Gemini's read-only mode (plan): edits and commands are denied before anyone is asked.
      if (options.readOnly) args.push('--approval-mode', 'plan')
      const env = launchEnv({ settings, instructions, policy, apiKey })
      const proc = machine.spawn('/bin/sh', args, { cwd, env, ...(sandbox && { sandbox: jailed(user, sandbox) }) })
      return startAcpSession(
        proc,
        { cwd, mcpServers: servers, ...(model && { model }), name: 'Gemini CLI' },
        { tool: named, hasInput, errors: GEMINI_ERRORS },
        (event) => {
          // Gemini says nothing of a limit but the turn's error: a used-up quota or a 429 it gave up retrying.
          if (event.type === 'turn.completed' && event.errorKind === 'rate_limit' && event.error) {
            emit({ type: 'limit.reached', message: event.error })
          }
          emit(hinted(event))
        },
      )
    },
  }
}

export const gemini = createGemini()
