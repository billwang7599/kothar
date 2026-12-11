import { join } from 'node:path'
import type { Adapter, EngineEvent, EngineStatus, Machine, Sandbox, SessionOptions, ToolKind } from '../shared.ts'
import {
  acpStdioServer,
  kindOfAcp,
  levelsOfEfforts,
  probeAcp,
  startAcpSession,
  type AcpMcpServer,
  type AcpToolCall,
} from './acp.ts'
import type { EngineErrors } from './error-kind.ts'
import { jsonOf, readSetupFiles, serversFromMap } from './setup.ts'
import { processUserEnv, type UserEnv } from './user-env.ts'
import { antigravityUsageResult } from './antigravity-usage.ts'

// Antigravity CLI (`agy`, antigravity.google/docs/cli) is Google's coding agent for the terminal, which replaces Gemini
// CLI for personal Google accounts. Kothar runs it as `agy acp`: the Agent Client Protocol over stdio (acp.ts).
// What agy 1.5.21 does over ACP, from a real handshake and one recorded prompt (antigravity.test.ts has the lines):
// - initialize offers four sign-ins (authMethods): Google (oauth-personal), Gemini Enterprise, a Gemini API key
//   (gemini-api-key, read from GEMINI_API_KEY) and Agent Platform (Vertex AI). session/new fails with ACP's
//   "Authentication required" (-32000) until one works.
// - session/new takes Kothar's MCP servers, stdio and HTTP; HTTP ones only with --process-per-session (its docs).
// - Its instructions: initialize's _meta.antigravity.systemPrompt.append says session/new takes text to add to the end
//   of agy's system prompt, as _meta.antigravity.systemPrompt.append. Kothar's instructions go there.
// - Models come as config options: `model` (gemini-4-hydrogen) and `thought_level` (low, medium, high, xhigh), so
//   Kothar picks both. The older `models` state lists each model-and-level pair (gemini-4-hydrogen-high); Kothar
//   doesn't use it.
// - It asks before commands and edits with session/request_permission (allow_once / reject_once), in its `default`
//   mode. Its `auto` mode would run workspace edits and "safe" commands without asking, so Kothar pins `default`.
// - A tool call names its tool (`name`, such as run_command) and gives its input (rawInput: {CommandLine} for a
//   command); an MCP tool is named mcp_<server>_<tool>. session/prompt's result has the turn's tokens.
// - A prompt sent during a turn steers it (its docs); acp.ts doesn't steer yet, so Kothar queues instead.
//
// Starting clean (design rule 8): agy keeps everything under ~/.gemini: its settings, rules (~/.gemini/GEMINI.md,
// AGENTS.md, config/rules), MCP servers (config/mcp_config.json), hooks, plugins, skills and saved conversations.
// `agy acp --gemini-dir <dir>` moves all of that, so each run gets a folder of its own, made fresh and removed after.
// The Google sign-in isn't in it: agy keeps it in the macOS keychain, which any --gemini-dir reaches, so nothing needs
// linking in. The commands agy runs keep the user's HOME. Only Kothar's settings file goes in the folder.
// What a project brings still loads, as agy has no switch for it: its AGENTS.md or GEMINI.md, .agents/rules, and
// .agents' MCP servers, hooks, plugins and skills. Kothar's sandbox applies to them either way.
//
// Built-in tools can't be switched: agy logs "Session asked to disable built-in tools; not supported by the default
// agent yet" (1.5.21). Its permission rules are what Kothar has: deny rules for a read-only turn and for complete.

export const ANTIGRAVITY_ERRORS: EngineErrors = {
  // Google's words for a used-up quota: a sign-in's ("You have exhausted your capacity on this model", "quota"), an API
  // key's ("You exceeded your current quota", RESOURCE_EXHAUSTED), an organisation's prepaid balance.
  limit: /exhausted your capacity|exceeded your current quota|quota exceeded|resource[_ ]exhausted|prepaid balance is insufficient/i,
}

// The model agy runs without a sign-in that says otherwise (agy models, 1.5.21, on a personal Google account).
export const ANTIGRAVITY_MODELS = ['gemini-4-hydrogen']

const PROBE_TIMEOUT_MS = 30_000
// How long a one-shot reply (complete) may take when the caller gives no limit of its own.
const COMPLETE_TIMEOUT_MS = 120_000

// The run's own --gemini-dir, made on the machine that runs agy, with Kothar's settings in it. Arguments go to
// `agy acp`; KOTHAR_AGY_SETTINGS carries the settings (on the environment, never in `ps`). agy's self-updater is off
// (AGY_CLI_DISABLE_AUTO_UPDATE), so a session never swaps the binary under another one.
export const LAUNCH = `dir=$(mktemp -d "\${TMPDIR:-/tmp}/kothar-agy.XXXXXX") || exit
trap 'rm -rf "$dir"' EXIT
trap 'exit 143' HUP INT TERM
mkdir -p "$dir/antigravity-cli" || exit
printf %s "$KOTHAR_AGY_SETTINGS" > "$dir/antigravity-cli/settings.json"
unset KOTHAR_AGY_SETTINGS
export AGY_CLI_DISABLE_AUTO_UPDATE=true
agy acp --gemini-dir "$dir" --disable-telemetry --process-per-session "$@"`

// Every action agy's permission rules name (antigravity.google/docs/permissions), for a call that may do nothing.
const EVERYTHING = ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)']

type SettingsOptions = {
  // Servers whose tools run without asking (Kothar's own, and an extension's the user let run freely).
  allowServers?: string[]
  // Servers whose tools ask first.
  askServers?: string[]
  // Change nothing: edits are denied (commands are left to Kothar's sandbox and permission answers).
  readOnly?: boolean
  // No built-in tools: only MCP tools are left (the Engine tools master switch).
  noTools?: boolean
  // No tools at all, MCP ones included (complete).
  nothing?: boolean
  // Bill a Gemini API key (GEMINI_API_KEY) rather than the Google sign-in.
  apiKey?: boolean
}

/** Kothar's settings.json for an agy run (antigravity.google/docs/settings?app=cli). */
export function antigravitySettings(options: SettingsOptions = {}) {
  const { allowServers = [], askServers = [], readOnly, noTools, nothing, apiKey } = options
  const builtIn = EVERYTHING.filter((rule) => !rule.startsWith('mcp('))
  const deny = nothing ? EVERYTHING : noTools ? builtIn : readOnly ? ['write_file(*)'] : []
  const rule = (name: string) => `mcp(${name}/*)`
  return {
    // Ask before edits and commands (not `auto`), so Kothar's permission answers decide.
    agentMode: 'default',
    toolPermission: 'request-review',
    notifications: false,
    showTips: false,
    showFeedbackSurvey: false,
    ...(apiKey && { modelProvider: 'gemini' }),
    permissions: { allow: allowServers.map(rule), ask: askServers.map(rule), deny },
  }
}

const USAGE_TIMEOUT_MS = 60_000

// A session's sign-in: the API key account's, picked with ACP's authenticate; else the keychain's Google sign-in.
const API_KEY_METHOD = 'gemini-api-key'
const launchEnv = (settings: object, apiKey?: string): Record<string, string> => ({
  KOTHAR_AGY_SETTINGS: JSON.stringify(settings),
  ...(apiKey && { GEMINI_API_KEY: apiKey.trim() }),
})

// agy refreshes a Google sign-in where it keeps it: the login keychain.
function jailed(user: UserEnv, sandbox: Sandbox): Sandbox {
  const keychain = join(user.home, 'Library', 'Keychains', 'login.keychain-db*')
  return { ...sandbox, writable: [...sandbox.writable, keychain] }
}

// agy's built-in tools by name (1.5.21), as Kothar classes them. Others fall back to the call's ACP kind.
const KINDS: Record<string, ToolKind> = {
  run_command: 'shell',
  send_command_input: 'shell',
  write_to_file: 'edit',
  replace_file_content: 'edit',
  multi_replace_file_content: 'edit',
  write_file: 'edit',
  edit_file: 'edit',
  view_file: 'read',
  view_file_outline: 'read',
  view_content_chunk: 'read',
  read_file: 'read',
  list_dir: 'read',
  grep_search: 'search',
  find_by_name: 'search',
  codebase_search: 'search',
  read_url_content: 'fetch',
  search_web: 'fetch',
}

// Where a call's input names its file or folder, and its command (agy's tools take PascalCase arguments).
const PATH_KEYS = ['AbsolutePath', 'TargetFile', 'FilePath', 'File', 'SearchPath', 'DirectoryPath', 'SearchDirectory', 'path']
const COMMAND_KEYS = ['CommandLine', 'command']

const firstString = (input: any, keys: string[]) => {
  for (const key of keys) if (typeof input?.[key] === 'string' && input[key]) return input[key] as string
  return undefined
}

/** How Kothar names and classes an agy tool call. */
export function antigravityToolOf(call: AcpToolCall) {
  const named = typeof call.name === 'string' && call.name ? call.name : undefined
  const title = call.title ?? call.firstTitle ?? ''
  const name = named ?? (title || 'tool')
  const kind: ToolKind = named?.startsWith('mcp_') ? 'mcp' : ((named ? KINDS[named] : undefined) ?? kindOfAcp(call.kind))
  const input = call.rawInput
  const command = kind === 'shell' ? (firstString(input, COMMAND_KEYS) ?? title) : undefined
  const reads = kind === 'edit' || kind === 'read' || kind === 'search'
  const path = reads ? (firstString(input, PATH_KEYS) ?? call.locations[0]) : undefined
  const summary = (command ?? path ?? (title || name)).replace(/\s+/g, ' ').trim() || name
  return { name, kind, summary, ...(path !== undefined && { path }), ...(command !== undefined && { command }) }
}

// ACP wants a stdio server's command as an absolute path.
const absolute = (command: string, args: string[]) =>
  command.startsWith('/') ? { command, args } : { command: '/usr/bin/env', args: [command, ...args] }

/** What session/new's _meta carries: Kothar's instructions, added to the end of agy's system prompt. */
const systemPromptMeta = (text: string) => ({ antigravity: { systemPrompt: { append: text } } })

type RunOptions = {
  cwd: string
  settings: object
  instructions: string
  servers: AcpMcpServer[]
  extraDirs?: string[]
  model?: string
  thinking?: SessionOptions['thinking']
  apiKey?: string
  sandbox?: Sandbox
}

export function createAntigravity(user: UserEnv = processUserEnv()): Adapter {
  const startRun = (machine: Machine, run: RunOptions, emit: (event: EngineEvent) => void) => {
    const args = ['-c', LAUNCH, 'agy']
    // agy's file tools work in the workspace: the chat's folder and these.
    for (const dir of run.extraDirs ?? []) args.push('--add-dir', dir)
    const env = launchEnv(run.settings, run.apiKey)
    const proc = machine.spawn('/bin/sh', args, { cwd: run.cwd, env, ...(run.sandbox && { sandbox: jailed(user, run.sandbox) }) })
    return startAcpSession(
      proc,
      {
        cwd: run.cwd,
        mcpServers: run.servers,
        name: 'Antigravity CLI',
        meta: systemPromptMeta(run.instructions),
        ...(run.model && { model: run.model }),
        ...(run.thinking && { thinking: run.thinking }),
        ...(run.apiKey && { authMethod: API_KEY_METHOD }),
      },
      { tool: antigravityToolOf, errors: ANTIGRAVITY_ERRORS },
      (event) => {
        // agy says nothing of a limit but the turn's error: a used-up quota or a rate limit it gave up retrying.
        if (event.type === 'turn.completed' && event.errorKind === 'rate_limit' && event.error) {
          emit({ type: 'limit.reached', message: event.error })
        }
        emit(event)
      },
    )
  }

  // Detection and the Default account's status both ask at startup, so they share one probe while it runs.
  let probing: ReturnType<typeof probeAcp> | undefined
  const probe = (machine: Machine) => {
    if (probing) return probing
    const env = launchEnv(antigravitySettings())
    const cwd = user.home
    const proc = machine.spawn('/bin/sh', ['-c', LAUNCH, 'agy'], { cwd, env })
    probing = probeAcp(proc, cwd, PROBE_TIMEOUT_MS).finally(() => (probing = undefined))
    return probing
  }

  return {
    id: 'antigravity',
    name: 'Antigravity CLI',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    imageInput: true,
    kotharMcp: true,

    // No history to read folders from; its MCP servers (agy's config/mcp_config.json and Gemini CLI's settings.json,
    // where url is SSE and httpUrl streamable HTTP), skills folder and global GEMINI.md and AGENTS.md, all in ~/.gemini.
    userSetup: async (machine) => {
      const dir = join(user.home, '.gemini')
      const agy = join(dir, 'config', 'mcp_config.json')
      const gemini = join(dir, 'settings.json')
      const files = await readSetupFiles(machine, {
        configs: [agy, gemini],
        instructions: [join(dir, 'GEMINI.md'), join(dir, 'AGENTS.md')],
        skills: [join(dir, 'skills')],
      })
      const mapOf = (file: string) => {
        const json = jsonOf(files.configs.get(file))
        return json && typeof json === 'object' && 'mcpServers' in json ? json.mcpServers : undefined
      }
      return {
        mcpServers: [...serversFromMap(mapOf(agy), agy, 'gemini'), ...serversFromMap(mapOf(gemini), gemini, 'gemini', 'Gemini CLI')],
        skills: files.skills,
        instructions: files.instructions,
      }
    },

    async detect(machine): Promise<EngineStatus> {
      const version = await machine.run('agy', ['--version'], { cwd: '/' }).catch(() => null)
      if (version?.code !== 0) return { installed: false, signedIn: false }
      const detail = `agy ${version.stdout.trim()}`
      // ACP has no way to list models or check a sign-in without a session: a throwaway one, with no prompt, says both.
      const found = await probe(machine)
      const models = found.models.length ? found.models : ANTIGRAVITY_MODELS
      const status: EngineStatus = {
        installed: true,
        signedIn: !found.needsAuth && !found.error,
        detail,
        models,
        defaultModel: found.current && models.includes(found.current) ? found.current : models[0],
        ...(found.efforts.length && { thinking: levelsOfEfforts(found.efforts) }),
      }
      if (found.needsAuth) return { ...status, detail: 'Run agy in a terminal and sign in, or add an API key' }
      if (found.error) return { ...status, detail: `${detail}: ${found.error}` }
      return status
    },

    accounts: {
      // The Google sign-in is the Mac's (the keychain): Default is signed in when a session can start on it.
      async status(machine) {
        const found = await probe(machine)
        const signedIn = !found.needsAuth && !found.error
        // agy tells ACP nothing of who is signed in, so the row names the kind of sign-in (the UI shows a Default
        // account with no label as not signed in).
        return signedIn ? { signedIn, label: 'Google sign-in' } : { signedIn }
      },
      // No login: agy keeps one Google sign-in for the whole Mac, in the keychain, so Kothar can't keep a second one
      // apart. New accounts are API keys only (keysOnly); the Google sign-in happens in a terminal, with `agy`.
      async logout() {},
      // A Gemini API key (aistudio.google.com): Kothar keeps it, and each session gets it as GEMINI_API_KEY.
      apiKeys: true,
    },

    // /usage: agy's own `agy usage` (antigravity-usage.ts), the Google sign-in's quota, with no turn or model call. An
    // API key has no quota agy can report.
    async usage(machine, { cwd, apiKey }) {
      if (apiKey) return undefined
      const { code, stdout, stderr } = await machine.run('agy', ['usage', '--json'], { cwd, timeoutMs: USAGE_TIMEOUT_MS })
      return antigravityUsageResult(stdout, stderr, code ?? 1)
    },

    // One reply, no tools: an ACP session with every tool denied, the system prompt appended, one prompt.
    complete(machine, { cwd, system, prompt, schema, model, timeoutMs, apiKey, sandbox, onUsage }) {
      const text = schema
        ? `${system}\n\nReply with only JSON that matches this JSON Schema:\n${JSON.stringify(schema)}`
        : system
      const settings = antigravitySettings({ nothing: true, apiKey: apiKey !== undefined })
      return new Promise<string>((resolve, reject) => {
        let reply = ''
        let settled = false
        const done = (error?: string) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          session.close()
          if (error) reject(new Error(error))
          else resolve(reply)
        }
        const session = startRun(machine, { cwd, settings, instructions: text, servers: [], model, apiKey, sandbox }, (event) => {
          if (event.type === 'text.completed') reply += event.text
          else if (event.type === 'turn.usage') onUsage?.(event.usage)
          else if (event.type === 'permission.requested') session.respond(event.requestId, false)
          else if (event.type === 'turn.completed') done(event.error)
          else if (event.type === 'session.ended') done(event.error ?? 'Antigravity CLI exited')
        })
        const timer = setTimeout(() => done('Antigravity CLI gave no answer in time'), timeoutMs || COMPLETE_TIMEOUT_MS)
        session.prompt(prompt)
      })
    },

    start(machine, options, emit) {
      const { cwd, instructions, kotharMcp, mcpServers = [], extraDirs = [], model, thinking, apiKey, sandbox } = options
      const servers: AcpMcpServer[] = []
      if (kotharMcp) {
        // In session/new, on agy's stdin, so the token stays out of `ps`.
        const headers = [{ name: 'Authorization', value: `Bearer ${kotharMcp.token}` }]
        servers.push({ type: 'http', name: 'kothar', url: kotharMcp.url, headers })
      }
      for (const server of mcpServers) {
        servers.push(acpStdioServer({ ...server, ...absolute(server.command, server.args ?? []) }))
      }
      // Kothar's own server's tools run without asking, as on Claude Code; an extension's ask unless the user let them.
      const allowServers = [...(kotharMcp ? ['kothar'] : []), ...mcpServers.filter((s) => s.allowTools).map((s) => s.name)]
      const askServers = mcpServers.filter((s) => !s.allowTools).map((s) => s.name)
      const settings = antigravitySettings({
        allowServers,
        askServers,
        readOnly: options.readOnly,
        noTools: options.noTools,
        apiKey: apiKey !== undefined,
      })
      return startRun(machine, { cwd, settings, instructions, servers, extraDirs, model, thinking, apiKey, sandbox }, emit)
    },
  }
}

export const antigravity = createAntigravity()
