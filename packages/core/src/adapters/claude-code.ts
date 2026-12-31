import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { type AccountStatus, type Adapter, isRecord, type EngineToolSpec, type Machine, type Question, type Sandbox, type ThinkingLevel, type ToolKind, type Usage, type UsageWindow, type EditDiff } from '../shared.ts'
import { usageByModel } from '../usage.ts'
import { isoOf } from '../util.ts'
import { onJsonLines, unreadableEnd } from './jsonl.ts'
import { recentFoldersIn } from './history.ts'
import { claudeLeft, commandsFrom, jsonOf, readCommands, readSetupFiles, serversFromMap } from './setup.ts'
import { processUserEnv, type UserEnv } from './user-env.ts'
import { type EngineErrors, withKind } from './error-kind.ts'
import { withImages } from './tool-images.ts'
import { changed, diffOfHunks, diffOfTexts, joinDiffs } from './edit-diff.ts'
import { claudeUsageResult } from './claude-usage.ts'
import { openClaudeOptOuts } from './claude-opt-outs.ts'
import { engineEnded, engineStopped } from './exit-words.ts'
import { askOnce } from './ask-once.ts'
import { watchLogin } from './browser-login.ts'
import { openLaunchFiles, tooLongToPass } from './launch-files.ts'
import { MCP_CALL_TIMEOUT_S, withSchema } from './session-inputs.ts'

// Claude Code's own wording (2.1): "Unable to connect to API", but not its TLS and certificate errors, which waiting
// won't fix; the service shedding load in words that would otherwise read as a usage limit; and a login that can't be
// renewed ("this login reached its time limit and cannot be renewed. Run `claude auth login`").
export const CLAUDE_ERRORS: EngineErrors = {
  auth: /cannot be renewed|run `?claude (?:auth )?login|invalid api key/i,
  network: /unable to connect to api(?!: ssl)/i,
  notLimit: /temporarily limiting requests|not your usage limit/i,
}

// One model's usage in a result's modelUsage or model_usage_since_last_result (2.1), in Kothar's words. Its
// inputTokens leave out cache reads and writes, as Kothar's do.
const usageOfModel = (u: any): Usage => ({
  inputTokens: u?.inputTokens,
  outputTokens: u?.outputTokens,
  cacheReadTokens: u?.cacheReadInputTokens,
  cacheWriteTokens: u?.cacheCreationInputTokens,
  costUsd: u?.costUSD,
})

/**
 * What a result's model calls used, one entry per model. Claude Code's model_usage_since_last_result covers the calls
 * since its previous result; without it (older versions), the change in modelUsage since `seen` (the running totals of
 * the session, by model), which this updates. A one-shot call passes a new map.
 */
export function claudeUsage(result: any, seen: Map<string, Usage>): Usage[] {
  const totals = isRecord(result?.modelUsage) ? result.modelUsage : {}
  const since = isRecord(result?.model_usage_since_last_result) ? result.model_usage_since_last_result : undefined
  const changes: [string, Usage][] = []
  for (const [model, raw] of Object.entries(totals)) {
    const now = usageOfModel(raw)
    const before = seen.get(model) ?? {}
    seen.set(model, now)
    if (since) continue
    const delta: Usage = {}
    for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'costUsd'] as const) {
      if (typeof now[field] === 'number') delta[field] = now[field] - (before[field] ?? 0)
    }
    changes.push([model, delta])
  }
  const entries: [string, Usage][] = since ? Object.entries(since).map(([model, raw]) => [model, usageOfModel(raw)]) : changes
  return usageByModel(entries, (usage) => usage)
}

const KINDS: Record<string, ToolKind> = {
  Bash: 'shell',
  // Runs its `command` in the background and wakes the turn when it exits: a shell command all the same, so the
  // permission answers read the command as they do Bash's.
  Monitor: 'shell',
  Edit: 'edit',
  Write: 'edit',
  NotebookEdit: 'edit',
  Read: 'read',
  Grep: 'search',
  Glob: 'search',
  WebFetch: 'fetch',
  WebSearch: 'fetch',
}

// Claude Code's built-in tools (2.1.319's list, plus older names), for Settings → Engines → Tools. Tools it reports that
// aren't here show there as new.
const CLAUDE_TOOLS: EngineToolSpec[] = [
  { name: 'Bash', capability: 'shell', group: 'core' },
  { name: 'Edit', capability: 'edit', group: 'core' },
  { name: 'Write', capability: 'edit', group: 'core' },
  { name: 'MultiEdit', capability: 'edit', group: 'core' },
  { name: 'NotebookEdit', capability: 'edit', group: 'core' },
  { name: 'Read', capability: 'read', group: 'core' },
  { name: 'Grep', capability: 'search', group: 'core' },
  { name: 'Glob', capability: 'search', group: 'core' },
  { name: 'WebFetch', capability: 'web', group: 'core' },
  { name: 'WebSearch', capability: 'web', group: 'core' },
  // Its questions come to Kothar as question.asked, so the user answers them in the chat.
  { name: 'AskUserQuestion', capability: 'questions', group: 'core' },
  // Loads the schemas of tools Claude Code defers, Kothar's MCP tools among them.
  { name: 'ToolSearch', capability: 'tool-search', group: 'core' },
  // Its subagents run out of sight, where the user can't open or stop them; Kothar's workers replace them. `Task` is
  // the tool's name before Claude Code 2.1.
  { name: 'Agent', capability: 'subagents', group: 'replaced' },
  { name: 'Task', capability: 'subagents', group: 'replaced' },
  // A command in the background that wakes the turn as it exits, and the tool that stops one.
  { name: 'Monitor', capability: 'background-shell', group: 'replaced' },
  { name: 'TaskStop', capability: 'background-shell', group: 'replaced' },
  { name: 'TodoWrite', capability: 'todos', group: 'replaced' },
  { name: 'EnterPlanMode', capability: 'plan-mode', group: 'replaced' },
  { name: 'ExitPlanMode', capability: 'plan-mode', group: 'replaced' },
  { name: 'Skill', capability: 'skills', group: 'replaced' },
  { name: 'Workflow', capability: 'subagents', group: 'outside' },
  { name: 'CronCreate', capability: 'scheduling', group: 'outside' },
  { name: 'CronDelete', capability: 'scheduling', group: 'outside' },
  { name: 'CronList', capability: 'scheduling', group: 'outside' },
  { name: 'ScheduleWakeup', capability: 'scheduling', group: 'outside' },
  { name: 'RemoteTrigger', capability: 'scheduling', group: 'outside' },
  { name: 'EnterWorktree', capability: 'worktrees', group: 'outside' },
  { name: 'ExitWorktree', capability: 'worktrees', group: 'outside' },
  { name: 'SendMessage', capability: 'messaging', group: 'outside' },
  { name: 'ListAgents', capability: 'messaging', group: 'outside' },
  { name: 'PushNotification', capability: 'notifications', group: 'outside' },
  { name: 'PublishPlugin', capability: 'publishing', group: 'outside' },
  { name: 'ShareOnboardingGuide', capability: 'publishing', group: 'outside' },
  { name: 'DesignSync', capability: 'publishing', group: 'outside' },
  { name: 'ReportFindings', group: 'outside' },
]

// What a session turns off when the core gives no tool choices (tests, one-off callers): Claude Code's subagents.
const TOOLS_OFF = ['Agent', 'Task']

// With every built-in tool off, ToolSearch stays: Claude Code may defer MCP tools behind it, Kothar's among them.
const NO_TOOLS = ['ToolSearch']

const SUMMARY_FIELDS: Partial<Record<ToolKind, string[]>> = {
  shell: ['command'],
  edit: ['file_path', 'notebook_path'],
  read: ['file_path'],
  search: ['pattern', 'query'],
  fetch: ['url', 'query'],
}

// Full model ids Claude Code accepts. Its own list (its initialize reply, modelsOf) names only the current model of each
// family, so these stay offered beside it: older versions still run, and users' saved picks name them. They're also
// the whole list, with MODEL_EFFORTS and DEFAULTS, when Claude Code gives no reply.
const MODELS = [
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-opus-5-6',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-opus-4-6',
  'claude-opus-4-5',
  'claude-sonnet-5-6',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
  'claude-sonnet-4-5',
  'claude-haiku-5-5',
  'claude-haiku-4-5',
]
// The thinking levels Claude Code takes, passed as --effort as they are. It can't turn thinking off, so `off` isn't one.
const EFFORTS: ThinkingLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
// Models that take fewer --effort levels than EFFORTS; Claude Code silently lowers or drops the rest. From Claude
// Code 2.1.319's own model list (supportedEffortLevels in its initialize reply) and, for the 4.5 models it doesn't
// list, its effort, xhigh and max checks.
const MODEL_EFFORTS: Record<string, ThinkingLevel[]> = {
  'claude-opus-4-6': ['low', 'medium', 'high', 'max'],
  'claude-sonnet-4-6': ['low', 'medium', 'high', 'max'],
  'claude-opus-4-5': ['low', 'medium', 'high'],
  'claude-sonnet-4-5': [],
  'claude-haiku-4-5': [],
}
// What Claude Code runs with no flags on a claude.ai or API login (code.claude.com/docs/en/model-config); its own
// list's "default" row names the model when it replies.
const DEFAULTS = { defaultModel: 'claude-opus-5-6', defaultThinking: 'medium' as const }

// Claude Code's model list, from a short-lived headless claude's initialize reply. The handshake sends no prompt and
// calls no model: Claude Code 2.1.354 answers it in ~0.1-0.3 s from what it knows, and with nonessential traffic off
// it makes no request at all (checked against a local API stand-in, on an API-key and a claude.ai login). Nothing is
// written to it after the reply; it's closed at once.
const MODELS_ENV = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
const MODELS_REQUEST_ID = 'kothar-models'
const MODELS_TIMEOUT_MS = 15_000

/** Starts claude headless, asks for its initialize reply and closes it: the reply, or undefined if none came. */
async function initializeReply(machine: Machine, optOuts: Record<string, string>): Promise<any> {
  const proc = machine.spawn('claude', MODELS_ARGS, { cwd: '/', env: { ...optOuts, ...MODELS_ENV } })
  return askOnce<any>(proc, {
    timeoutMs: MODELS_TIMEOUT_MS,
    ask: { type: 'control_request', request_id: MODELS_REQUEST_ID, request: { subtype: 'initialize' } },
    onMessage(msg, { finish }) {
      const response = msg.type === 'control_response' ? msg.response : undefined
      if (response?.request_id !== MODELS_REQUEST_ID) return
      finish(() => (response.subtype === 'success' ? response.response : undefined))
    },
    onExit: () => undefined,
    onTimeout: () => undefined,
  })
}

/**
 * What Claude Code offers, from its initialize reply's models: each row's full id (resolvedModel; a row with only an
 * alias like "opus" keeps the alias), its effort levels where they differ from EFFORTS, and the "default" row's model.
 * The fixed MODELS it doesn't name follow, as older versions it still runs. Undefined when the reply lists no models.
 */
function modelsOf(reply: any) {
  const rows: any[] = Array.isArray(reply?.models) ? reply.models.filter(isRecord) : []
  const listed = new Map<string, ThinkingLevel[] | undefined>()
  let defaultModel: string | undefined
  for (const row of rows) {
    const id = str(row.resolvedModel) || str(row.value)
    if (!id) continue
    if (id === 'default') continue
    if (row.value === 'default') defaultModel ??= id
    if (listed.has(id)) continue
    const levels = Array.isArray(row.supportedEffortLevels) ? EFFORTS.filter((l) => row.supportedEffortLevels.includes(l)) : undefined
    listed.set(id, row.supportsEffort === false ? [] : levels)
  }
  if (!listed.size) return undefined
  const models = [...listed.keys(), ...MODELS.filter((id) => !listed.has(id))]
  const modelThinking: Record<string, ThinkingLevel[]> = {}
  for (const id of models) {
    const levels = listed.has(id) ? listed.get(id) : MODEL_EFFORTS[id]
    if (levels && levels.join() !== EFFORTS.join()) modelThinking[id] = levels
  }
  const fallback = models.includes(DEFAULTS.defaultModel) ? DEFAULTS.defaultModel : models[0]!
  return {
    models,
    thinking: EFFORTS,
    modelThinking,
    defaultModel: defaultModel ?? fallback,
    defaultThinking: DEFAULTS.defaultThinking,
  }
}

const CLEAN_ARGS = [
  '--no-session-persistence',
  '--setting-sources', '',
  '--strict-mcp-config',
  '--disable-slash-commands',
  '--settings', '{"autoMemoryEnabled":false,"attribution":false}',
]
// The models probe (initializeReply): headless and clean, with no tools.
const MODELS_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...CLEAN_ARGS, '--tools', '']

const DECLINED = 'The user declined to answer.'
// An error result that means the account is out of usage; older versions add `|<reset epoch>` to the first.
const LIMIT_ERROR = /usage limit reached|hit your (?:[\w-]+ )?limit|rate[_ ]limit|out of (?:extra )?usage/i
const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'weekly',
  seven_day_opus: 'weekly Opus',
  seven_day_sonnet: 'weekly Sonnet',
}
// Claude Code's rate-limit windows and statuses as Kothar's UsageWindow. seven_day_overage_included is a weekly limit some
// models have to themselves; which ones, the event doesn't say.
const WINDOW_KINDS: Record<string, UsageWindow['kind']> = {
  five_hour: 'short',
  seven_day: 'weekly',
  seven_day_opus: 'weeklyOpus',
  seven_day_sonnet: 'weeklySonnet',
  seven_day_overage_included: 'weeklyModel',
}
const WINDOW_STATUSES: Record<string, UsageWindow['status']> = { allowed: 'ok', allowed_warning: 'warning', rejected: 'reached' }
/**
 * The windows a rate_limit_event reports. unifiedWindows (seen in 2.1.354) has every window as of the last reply, each
 * with how much is used; the event's own fields are about one window, the one that limits the account now, and are all
 * older versions send (with no percentage). utilization can pass 1 when use runs past the cap: that's all used. A window
 * Kothar doesn't know, or that says neither how much nor how close, is left out.
 */
function usageWindowsOf(info: any): UsageWindow[] {
  const all: Record<string, any> = isRecord(info.unifiedWindows) ? { ...info.unifiedWindows } : {}
  const own = info.rateLimitType
  if (typeof own === 'string') {
    const { status, utilization, resetsAt } = info
    const listed = isRecord(all[own]) ? all[own] : {}
    // The event's own status says whether requests are refused, so its rejection stands whatever the window's says.
    all[own] = { utilization, resetsAt, ...listed, status: status === 'rejected' ? status : (listed.status ?? status) }
  }
  return Object.entries(all).flatMap(([name, window]): UsageWindow[] => {
    const kind = Object.hasOwn(WINDOW_KINDS, name) ? WINDOW_KINDS[name] : undefined
    if (!kind || !isRecord(window)) return []
    const { utilization } = window
    const usedFraction = typeof utilization === 'number' && utilization >= 0 ? Math.min(1, utilization) : undefined
    const status = WINDOW_STATUSES[String(window.status)]
    if (usedFraction === undefined && !status) return []
    const resetsAt = isoOf(window.resetsAt)
    return [{ kind, ...(usedFraction !== undefined && { usedFraction }), ...(status && { status }), ...(resetsAt && { resetsAt }) }]
  })
}
// A Kothar tool call can run for minutes (deep_research) or wait on the user. Claude Code (2.1.319) ends an HTTP MCP
// request after 60 s, and a call that sends nothing after 5 minutes, unless the server's `timeout` (ms) or
// MCP_TOOL_TIMEOUT raises both; progress notifications don't extend either. The env covers versions without `timeout`.
const MCP_CALL_TIMEOUT_MS = MCP_CALL_TIMEOUT_S * 1000
// Anthropic's API refuses an image whose base64 is over 5 MB; the prompt still names it by path.
export const MAX_IMAGE_BASE64_CHARS = 5 * 1024 * 1024
// The login prints its manual sign-in link inside an OSC 8 hyperlink, ended by BEL or ESC.
// oxlint-disable-next-line no-control-regex -- the link ends at BEL or ESC on purpose
const LOGIN_URL = /https:\/\/[^\s\x07\x1b]+(?=[\s\x07\x1b])/

// /usage on its own: no session saved, no settings, MCP servers or tools, and one turn at most (it takes none).
const USAGE_ARGS = ['-p', '/usage', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--output-format', 'json', '--max-turns', '1']
const USAGE_TIMEOUT_MS = 60_000

// How long Claude Code keeps its message cache marks. On a subscription it marks everything for an hour, and an
// hour's cache write costs twice a plain input token (five minutes': 1.25×). A Kothar session's messages are new each
// time and only re-read within the turn, seconds apart, so they're marked for five minutes. The system prompt keeps
// Claude Code's hour: Kothar's instructions and the memory view's stable part end it, and the next message re-reads
// them (memory.ts memoryInstructionsPart).
export const MESSAGES_CACHE_TTL = '5m'
const CACHE_ENV = { CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL: MESSAGES_CACHE_TTL }

// Each account is its own config folder; Claude Code keys its keychain login by that folder's path.
const accountEnv = (accountDir?: string, apiKey?: string): Record<string, string> =>
  accountDir ? { CLAUDE_CONFIG_DIR: accountDir, ...(apiKey && { ANTHROPIC_API_KEY: apiKey }) } : {}

// A start's env option, left out when there's nothing in it.
const envOption = (env: Record<string, string>) => (Object.keys(env).length ? { env } : {})

// Claude Code's tools that write files, taken away in a read-only turn.
const READ_ONLY_DENIED = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

// Claude Code's options for text in a file (code.claude.com/docs/en/cli-reference): --append-system-prompt-file and
// --system-prompt-file beside the plain ones, and --mcp-config, which takes a file as well as a string.
const MCP_FILE = 'claude-mcp.json'
const PROMPT_FILE = 'claude-prompt.txt'

// Claude Code ignores TMPDIR, and needs its shell snapshots for Bash. A login refresh takes the refresh lock, then
// the storage lock to save to the keychain (on Linux, .credentials.json); without the second, the new login is lost and
// the account signed out.
function jailed(user: UserEnv, sandbox: Sandbox, accountDir?: string) {
  const configDir = accountDir ?? user.env.CLAUDE_CONFIG_DIR ?? join(user.home, '.claude')
  const locks = [join(configDir, '.oauth_refresh.lock*'), join(configDir, '.storage-write.lock')]
  const keychain = join(user.home, 'Library', 'Keychains', 'login.keychain-db*')
  // On Linux the login is a file in the config folder, rewritten on refresh.
  const login = user.platform === 'linux' ? [join(configDir, '.credentials.json*')] : []
  const writable = [...sandbox.writable, join(configDir, 'shell-snapshots'), ...locks, keychain, ...login]
  return {
    sandbox: { ...sandbox, writable },
    env: sandbox.tmpDir ? { CLAUDE_CODE_TMPDIR: sandbox.tmpDir } : undefined,
  }
}

// The plan a claude.ai login is on, from `claude auth status`'s subscriptionType ("max", "pro", "team", "enterprise"),
// in Anthropic's words: "Claude Max". Nothing for an API-key login or a value it doesn't recognise as a word.
export const planOf = (status: { authMethod?: unknown; subscriptionType?: unknown }) => {
  const kind = status.subscriptionType
  if (status.authMethod !== 'claude.ai' || typeof kind !== 'string' || !/^[a-z]+$/i.test(kind)) return undefined
  return `Claude ${kind[0]!.toUpperCase()}${kind.slice(1).toLowerCase()}`
}

async function authStatus(machine: Machine, env: Record<string, string>): Promise<AccountStatus> {
  const options = { cwd: '/', ...envOption(env) }
  const auth = await machine.run('claude', ['auth', 'status'], options).catch(() => null)
  try {
    const status = JSON.parse(auth?.stdout ?? '')
    const plan = planOf(status)
    return {
      signedIn: status.loggedIn === true,
      ...(typeof status.email === 'string' && { label: status.email }),
      ...(plan && { plan }),
    }
  } catch {
    return { signedIn: false }
  }
}

// The file a permission request touches: the edited or read file, or for a search, its folder joined with its file
// filter, so a policy can tell a search of `.env*` files from a search of the project.
const pathOf = (kind: ToolKind, input: Record<string, unknown> | undefined): unknown => {
  if (kind === 'edit') return input?.file_path ?? input?.notebook_path
  if (kind === 'read') return input?.file_path
  if (kind !== 'search') return undefined
  const folder = typeof input?.path === 'string' ? input.path : undefined
  const glob = typeof input?.glob === 'string' ? input.glob : undefined
  return glob ? join(folder ?? '.', glob) : folder
}

const kindOf = (name: string): ToolKind => (name.startsWith('mcp__') ? 'mcp' : (KINDS[name] ?? 'other'))

const questionsOf = (input: any): Question[] =>
  (input?.questions ?? []).map((q: any) => ({
    header: String(q.header ?? ''),
    question: String(q.question ?? ''),
    options: (q.options ?? []).map((o: any) => ({
      label: String(o.label ?? ''),
      description: String(o.description ?? ''),
    })),
    multiSelect: q.multiSelect === true,
  }))

const str = (value: unknown) => (typeof value === 'string' ? value : undefined)

// What an Edit, MultiEdit or Write call will change, from its input: old and new strings (only a part of the file, so
// no line numbers), or a Write's whole new text. Claude Code's result numbers them (diffsOfResult).
function diffsOfInput(name: string, input: any): EditDiff[] | undefined {
  const path = str(input?.file_path)
  if (path === undefined) return undefined
  if (name === 'Edit' && str(input.new_string) !== undefined) return changed([diffOfTexts(path, str(input.old_string), input.new_string)])
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    const edits = input.edits.filter((e: any) => str(e?.new_string) !== undefined)
    return edits.length ? changed([joinDiffs(path, edits.map((e: any) => diffOfTexts(path, str(e.old_string), e.new_string)))]) : undefined
  }
  if (name === 'Write' && str(input.content) !== undefined) return changed([diffOfTexts(path, undefined, input.content, { numbered: true })])
  return undefined
}

// What an edit changed, from Claude Code's result for it (tool_use_result): the hunks it numbered (structuredPatch), or
// a new file's text.
function diffsOfResult(result: any): EditDiff[] | undefined {
  const path = str(result?.filePath)
  if (path === undefined) return undefined
  if (result.type === 'create' && str(result.content) !== undefined) return changed([diffOfTexts(path, undefined, result.content, { numbered: true, change: 'add' })])
  if (!Array.isArray(result.structuredPatch) || !result.structuredPatch.length) return undefined
  const hunks = result.structuredPatch
    .filter((h: any) => Array.isArray(h?.lines))
    .map((h: any) => ({
      ...(typeof h.oldStart === 'number' && { oldStart: h.oldStart }),
      ...(typeof h.newStart === 'number' && { newStart: h.newStart }),
      lines: h.lines.filter((l: unknown): l is string => typeof l === 'string' && /^[ +-]/.test(l)),
    }))
  return changed([diffOfHunks(path, hunks)])
}

function summarize(kind: ToolKind, input: any): string {
  const picked = SUMMARY_FIELDS[kind]?.map((key) => input?.[key]).find((value) => typeof value === 'string')
  return (picked ?? JSON.stringify(input) ?? '').replace(/\s+/g, ' ').trim()
}

const contentOf = (text: string, images: { mimeType: string; base64: string }[] = []) => {
  const blocks = images
    .filter(({ base64 }) => base64.length <= MAX_IMAGE_BASE64_CHARS)
    .map(({ mimeType, base64 }) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } }))
  return blocks.length ? [{ type: 'text', text }, ...blocks] : text
}

// Where a project keeps its own MCP servers for Claude Code, checked into the repo.
const PROJECT_SERVERS = '.mcp.json'

export function createClaudeCode(user: UserEnv = processUserEnv()): Adapter {
  // The user's own settings, whichever account a session runs on: an account's folder has none of theirs.
  const optOuts = openClaudeOptOuts(join(user.env.CLAUDE_CONFIG_DIR ?? join(user.home, '.claude'), 'settings.json'))
  return {
    id: 'claude-code',
    name: 'Claude Code',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    // Its free plan doesn't include Claude Code (code.claude.com/docs/en/setup).
    about: 'By Anthropic. Works with a paid Claude plan.',
    update: 'claude update',
    // Claude Code's own installer puts claude in ~/.local/bin (macOS and Linux; Windows has a PowerShell one).
    installOn: ['darwin', 'linux'],
    imageInput: true,
    kotharMcp: true,
    steering: true,
    limits: true,
    limitResets: { url: 'https://claude.ai/settings/usage', name: 'Claude' },
    tools: CLAUDE_TOOLS,

    // Its history, MCP servers (its own ~/.claude.json, with each project's, and Claude Desktop's), skills folder and
    // global CLAUDE.md, and its slash commands (offered as skills); and, counted only, what Import leaves (claudeLeft).
    userSetup: async (machine) => {
      const configDir = user.env.CLAUDE_CONFIG_DIR ?? join(user.home, '.claude')
      const config = user.env.CLAUDE_CONFIG_DIR ? join(configDir, '.claude.json') : join(user.home, '.claude.json')
      const desktop = join(user.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
      const settings = join(configDir, 'settings.json')
      const agents = join(configDir, 'agents')
      const [recentFolders, files] = await Promise.all([
        recentFoldersIn(machine, { kind: 'perProject', root: join(configDir, 'projects') }),
        readSetupFiles(machine, {
          configs: [config, desktop, settings],
          instructions: [join(configDir, 'CLAUDE.md')],
          skills: [join(configDir, 'skills')],
          commands: [join(configDir, 'commands')],
          counted: [agents],
        }),
      ])
      const own = jsonOf(files.configs.get(config))
      const projects = own && typeof own === 'object' && 'projects' in own && own.projects && typeof own.projects === 'object' ? Object.values(own.projects) : []
      const desktopJson = jsonOf(files.configs.get(desktop))
      const mcpServers = [
        ...serversFromMap(own && typeof own === 'object' && 'mcpServers' in own ? own.mcpServers : undefined, config),
        ...projects.flatMap((project: unknown) => serversFromMap(project && typeof project === 'object' && 'mcpServers' in project ? project.mcpServers : undefined, config)),
        ...serversFromMap(desktopJson && typeof desktopJson === 'object' && 'mcpServers' in desktopJson ? desktopJson.mcpServers : undefined, desktop, 'claude', 'Claude Desktop'),
      ]
      const commands = commandsFrom([join(configDir, 'commands')], files.commands)
      const left = claudeLeft(jsonOf(files.configs.get(settings)), own, files.counted.get(agents) ?? 0)
      return { recentFolders, mcpServers, skills: files.skills, instructions: files.instructions, commands, left, ...(recentFolders.length > 0 && { projectServers: PROJECT_SERVERS }) }
    },
    // A project's own commands, in its .claude/commands.
    commandsIn: (machine, folders) => readCommands(machine, folders.map((folder) => join(folder, '.claude', 'commands'))),
    // A project's own servers, in its .mcp.json (Claude Code's project scope).
    serversIn: async (machine, folders) => {
      const files = folders.map((folder) => join(folder, PROJECT_SERVERS))
      const { configs } = await readSetupFiles(machine, { configs: files })
      return files.flatMap((file) => {
        const json = jsonOf(configs.get(file))
        return serversFromMap(json && typeof json === 'object' && 'mcpServers' in json ? json.mcpServers : undefined, file)
      })
    },

    async detect(machine) {
      const env = await optOuts.read(machine)
      const options = { cwd: '/', ...envOption(env) }
      const version = await machine.run('claude', ['--version'], options).catch(() => null)
      if (version?.code !== 0) return { installed: false, signedIn: false }
      const [{ signedIn }, reply] = await Promise.all([authStatus(machine, env), initializeReply(machine, env)])
      const detail = version.stdout.trim()
      const offers = modelsOf(reply) ?? { models: MODELS, thinking: EFFORTS, modelThinking: MODEL_EFFORTS, ...DEFAULTS }
      return { installed: true, signedIn, detail, ...offers }
    },

    accounts: {
      status: async (machine, accountDir) => authStatus(machine, { ...(await optOuts.get(machine)), ...accountEnv(accountDir) }),

      login(machine, accountDir, emit) {
        const options = { cwd: accountDir ?? '/', ...envOption({ ...optOuts.known(machine), ...accountEnv(accountDir) }) }
        const proc = machine.spawn('claude', ['auth', 'login', '--claudeai'], options)
        watchLogin(proc, emit, {
          name: 'Claude Code',
          linkIn(output) {
            const url = output.match(LOGIN_URL)?.[0]
            return url ? { url } : undefined
          },
          errorIn: (text) => text.match(/Login failed:.*/)?.[0].trim(),
        })
        return {
          submitCode: (code) => proc.write(code.trim() + '\n'),
          cancel: () => proc.kill(),
        }
      },

      async logout(machine, accountDir) {
        const env = { ...(await optOuts.get(machine)), ...accountEnv(accountDir) }
        await machine.run('claude', ['auth', 'logout'], { cwd: '/', ...envOption(env) })
      },

      apiKeys: true,
    },

    async complete(machine, { cwd, system, prompt, schema, model, timeoutMs, accountDir, apiKey, sandbox, onUsage }) {
      const optedOut = await optOuts.get(machine)
      const args = ['-p', ...CLEAN_ARGS, '--tools', '', '--output-format', 'json', '--model', model]
      const files = openLaunchFiles()
      // --json-schema takes no file, so one too long to pass is asked for in the prompt.
      const schemaText = schema && JSON.stringify(schema)
      const inPrompt = schemaText !== undefined && tooLongToPass(schemaText)
      args.push(...files.option('--system-prompt', '--system-prompt-file', PROMPT_FILE, inPrompt ? withSchema(system, schema) : system))
      if (schemaText && !inPrompt) args.push('--json-schema', schemaText)
      const jail = sandbox && jailed(user, sandbox, accountDir)
      // A one-shot call's prompt is never sent again.
      const env = { ...optedOut, ...CACHE_ENV, ...accountEnv(accountDir, apiKey), ...jail?.env }
      const options = {
        cwd,
        input: prompt,
        timeoutMs,
        env,
        ...(jail && { sandbox: jail.sandbox }),
      }
      const { code, stdout, stderr } = await files.run(machine, 'claude', args, options)
      let reply: any
      try {
        reply = JSON.parse(stdout)
      } catch {}
      for (const usage of claudeUsage(reply, new Map())) onUsage?.(usage)
      if (code !== 0 || !reply || reply.is_error) {
        throw new Error(reply?.result || stderr.trim() || engineEnded('Claude Code', code))
      }
      return reply.structured_output === undefined ? String(reply.result ?? '') : JSON.stringify(reply.structured_output)
    },

    async usage(machine, { cwd, accountDir, apiKey }) {
      const env = { ...(await optOuts.get(machine)), ...accountEnv(accountDir, apiKey) }
      const { code, stdout, stderr } = await machine.run('claude', USAGE_ARGS, { cwd, timeoutMs: USAGE_TIMEOUT_MS, ...envOption(env) })
      return claudeUsageResult(stdout, stderr, code ?? 1, new Date())
    },

    start(machine, options, emit) {
      const { cwd, instructions, accountDir, apiKey, kotharMcp, mcpServers = [], extraDirs = [], readFiles = [] } =
        options
      const { model, thinking, sandbox } = options
      const args = [
        '-p',
        '--input-format', 'stream-json',
        '--output-format', 'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--permission-prompt-tool', 'stdio',
        ...CLEAN_ARGS,
        // Headless Claude Code omits thinking text unless asked; the flag is hidden from --help.
        '--thinking-display', 'summarized',
        // Echoes a steered message, with its uuid, once a turn takes it in.
        '--replay-user-messages',
      ]
      // The engine's tools as Settings has them (CLAUDE_TOOLS). A read-only turn has no edit tools at all; Bash still
      // asks, and Kothar refuses commands that change anything.
      if (options.noTools) args.push('--tools', NO_TOOLS.join(','))
      const off = [...(options.tools?.off ?? TOOLS_OFF), ...(options.readOnly ? READ_ONLY_DENIED : [])]
      const denied = [...new Set(off)]
      if (denied.length) args.push('--disallowedTools', ...denied)
      if (model) args.push('--model', model)
      if (thinking) args.push('--effort', thinking)
      for (const dir of extraDirs) args.push('--add-dir', dir)
      const jail = sandbox && jailed(user, sandbox, accountDir)
      const env: Record<string, string> = { ...optOuts.known(machine), ...CACHE_ENV, ...accountEnv(accountDir, apiKey), ...jail?.env }
      const files = openLaunchFiles(kotharMcp?.dir)
      const servers: Record<string, object> = {}
      if (kotharMcp) {
        // With the session's own folder, the token goes in the config file there (MCP_FILE), which no other
        // session can read; Claude Code's environment can be. Without one, Claude Code expands ${VAR} in headers, so
        // the token at least stays out of its arguments.
        const authorization = `Bearer ${kotharMcp.dir ? kotharMcp.token : '${KOTHAR_MCP_TOKEN}'}`
        servers.kothar = { type: 'http', url: kotharMcp.url, headers: { Authorization: authorization }, timeout: MCP_CALL_TIMEOUT_MS }
        if (!kotharMcp.dir) env.KOTHAR_MCP_TOKEN = kotharMcp.token
      }
      for (const server of mcpServers) {
        const { command, args: serverArgs = [], env: serverEnv = {} } = server
        servers[server.name] = { type: 'stdio', command, args: serverArgs, env: serverEnv, timeout: MCP_CALL_TIMEOUT_MS }
      }
      if (Object.keys(servers).length) {
        const config = JSON.stringify({ mcpServers: servers })
        // Always a file in the session's own folder, as it holds the token.
        if (kotharMcp?.dir) args.push('--mcp-config', files.write(MCP_FILE, config))
        else args.push(...files.option('--mcp-config', '--mcp-config', MCP_FILE, config))
        env.MCP_TOOL_TIMEOUT = String(MCP_CALL_TIMEOUT_MS)
      }
      const allowed = [
        ...(kotharMcp ? ['mcp__kothar__*'] : []),
        ...mcpServers.flatMap((server) => (server.allowTools ? [`mcp__${server.name}__*`] : [])),
        // Read rules are gitignore patterns, `//` from the root; `*`, `?` and `\` can't be escaped in them.
        ...readFiles.map((path) => `Read(/${path.replace(/[[\]]/g, '\\$&')})`),
      ]
      if (allowed.length) args.push('--allowedTools', ...allowed)
      if (instructions) args.push(...files.option('--append-system-prompt', '--append-system-prompt-file', PROMPT_FILE, instructions))
      const proc = files.spawn(machine, 'claude', args, {
        cwd,
        env,
        ...(jail && { sandbox: jail.sandbox }),
      })
      const send = (message: unknown) => proc.write(JSON.stringify(message) + '\n')
      const pendingInputs = new Map<string, any>()
      const reply = (requestId: string, decide: (input: any) => object) => {
        if (!pendingInputs.has(requestId)) return
        const response = decide(pendingInputs.get(requestId))
        pendingInputs.delete(requestId)
        send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })
      }
      let interrupted = false
      let closed = false
      let interruptCount = 0
      let limited = false
      // Steered messages written mid-turn and not yet taken in: Kothar's id by the uuid Claude Code knows, oldest first.
      const steers = new Map<string, string>()
      let cancelCount = 0
      // The session's usage so far by model (modelUsage), for Claude Code versions whose results carry only totals.
      const usageSeen = new Map<string, Usage>()
      // Steers asked back mid-turn (unsteer), by the cancel's request id: returned only once Claude Code answers that it
      // withdrew the message. Told no (cancelled: false), or by a version that can't, it stays a steer: it was taken in,
      // and lands, or comes back at the turn's end.
      const asked = new Map<string, string>()
      const settle = (uuid: unknown, type: 'steer.landed' | 'steer.returned') => {
        const id = typeof uuid === 'string' ? steers.get(uuid) : undefined
        if (id === undefined) return
        steers.delete(uuid as string)
        emit({ type, id })
      }
      const cancel = (uuid: string) => {
        const request_id = `cancel-${++cancelCount}`
        send({ type: 'control_request', request_id, request: { subtype: 'cancel_async_message', message_uuid: uuid } })
        return request_id
      }
      // A turn that ends with steers still waiting would run them as a turn of their own; Kothar queues them instead.
      // One steered while they're handed back (over) comes straight back too.
      let over = false
      const returnSteers = () => {
        over = true
        asked.clear()
        for (const uuid of [...steers.keys()]) {
          cancel(uuid)
          settle(uuid, 'steer.returned')
        }
      }
      const limit = (message: string, resetsAt?: string) => {
        if (limited) return
        limited = true
        emit({ type: 'limit.reached', message, ...(resetsAt && { resetsAt }) })
      }

      const handle = (msg: any) => {
        const subagent = msg.parent_tool_use_id != null
        switch (msg.type) {
          case 'system': {
            if (msg.subtype !== 'init' || !Array.isArray(msg.tools)) return
            const names = msg.tools.filter((name: unknown): name is string => typeof name === 'string' && !name.startsWith('mcp__'))
            return emit({ type: 'tools.listed', names })
          }
          case 'rate_limit_event': {
            const info = msg.rate_limit_info ?? {}
            const windows = usageWindowsOf(info)
            if (windows.length) emit({ type: 'usage.updated', windows })
            // Rejected but on overage (extra usage) means the turn goes on and is billed.
            if (info.status !== 'rejected' || info.isUsingOverage === true) return
            const name = LIMIT_NAMES[info.rateLimitType] ?? ''
            return limit(`The account's ${name ? `${name} ` : ''}usage limit is reached`, isoOf(info.resetsAt))
          }
          case 'stream_event': {
            const delta = msg.event?.delta
            if (subagent) return
            if (delta?.type === 'text_delta') emit({ type: 'text.delta', text: delta.text })
            if (delta?.type === 'thinking_delta' && delta.thinking) emit({ type: 'thinking.delta', text: delta.thinking })
            return
          }
          case 'assistant':
            for (const block of msg.message?.content ?? []) {
              // An API error arrives as a made-up reply, then again as the error result.
              const reply = block.type === 'text' && !subagent && msg.is_api_error_message !== true
              if (reply) emit({ type: 'text.completed', text: block.text })
              if (block.type === 'tool_use') {
                const kind = kindOf(block.name)
                const summary = summarize(kind, block.input)
                const named = block.input?.file_path ?? block.input?.notebook_path
                const path = kind === 'edit' || kind === 'read' ? named : undefined
                // By name, not kind: MultiEdit (older Claude Code) isn't classed as an edit here.
                const diffs = diffsOfInput(block.name, block.input)
                emit({
                  type: 'tool.started',
                  toolId: block.id,
                  name: block.name,
                  kind,
                  summary,
                  input: block.input,
                  ...(typeof path === 'string' && { path }),
                  ...(diffs && { diffs }),
                })
              }
            }
            return
          case 'command_lifecycle':
            if (msg.state === 'started') settle(msg.command_uuid, 'steer.landed')
            return
          case 'user':
            if (msg.isReplay === true) return settle(msg.uuid, 'steer.landed')
            if (!Array.isArray(msg.message?.content)) return
            const results = msg.message.content.filter((block: any) => block.type === 'tool_result')
            for (const block of msg.message.content) {
              if (block.type !== 'tool_result') continue
              // The message's result details belong to its one tool result; with more than one, whose is unclear.
              const diffs = results.length === 1 && block.is_error !== true ? diffsOfResult(msg.tool_use_result) : undefined
              const output =
                typeof block.content === 'string'
                  ? block.content
                  : (block.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')
              emit({ type: 'tool.completed', toolId: block.tool_use_id, output, isError: block.is_error === true, ...withImages(block.content), ...(diffs && { diffs }) })
            }
            return
          case 'control_request': {
            const request = msg.request ?? {}
            if (request.subtype !== 'can_use_tool') {
              // Claude Code waits forever on an unanswered control request.
              send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Unsupported' } })
              return
            }
            pendingInputs.set(msg.request_id, request.input)
            const toolId = request.tool_use_id ? { toolId: request.tool_use_id } : {}
            if (request.tool_name === 'AskUserQuestion') {
              const questions = questionsOf(request.input)
              emit({ type: 'question.asked', requestId: msg.request_id, ...toolId, questions })
              return
            }
            const kind = kindOf(request.tool_name)
            const path = pathOf(kind, request.input)
            const command = kind === 'shell' ? request.input?.command : undefined
            emit({
              type: 'permission.requested',
              requestId: msg.request_id,
              ...toolId,
              name: request.tool_name,
              kind,
              summary: summarize(kind, request.input),
              ...(typeof path === 'string' && { path }),
              ...(typeof command === 'string' && { command }),
              input: request.input,
            })
            return
          }
          case 'control_response': {
            const { request_id, response } = msg.response ?? {}
            const uuid = asked.get(request_id)
            asked.delete(request_id)
            if (response?.cancelled === true) settle(uuid, 'steer.returned')
            return
          }
          case 'result': {
            const failure = msg.is_error ? String(msg.result || msg.errors?.join('\n') || '') : ''
            if (!interrupted && LIMIT_ERROR.test(failure)) {
              const [text = failure, epoch] = failure.split('|')
              limit(text.trim(), isoOf(epoch))
            }
            const error = interrupted
              ? 'Interrupted'
              : msg.is_error
                ? msg.result || msg.errors?.join('\n') || msg.subtype || 'Claude Code failed'
                : undefined
            interrupted = false
            returnSteers()
            for (const usage of claudeUsage(msg, usageSeen)) emit({ type: 'turn.usage', usage })
            emit({ type: 'turn.completed', ...withKind(error, CLAUDE_ERRORS) })
          }
        }
      }

      // A line that couldn't be handled is lost (jsonl.ts reports it), and the turn goes on, unless Claude Code waits on
      // it: a control request gets an error answer, and a lost result ends the turn with an error, never left replying.
      const failed = (msg: any) => {
        if (msg.type === 'result') return emit({ type: 'turn.completed', error: unreadableEnd('Claude Code') })
        if (msg.type !== 'control_request' || msg.request_id === undefined) return
        pendingInputs.delete(msg.request_id)
        send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: "Kothar couldn't read this request" } })
      }
      const lines = onJsonLines(proc, handle, undefined, failed)
      proc.onExit((code, stderrTail) => {
        lines.flush()
        if (code === 0 || closed) return emit({ type: 'session.ended' })
        emit({ type: 'session.ended', ...withKind(stderrTail.trim() || engineStopped('Claude Code', code), CLAUDE_ERRORS) })
      })

      return {
        prompt(text, images = []) {
          limited = false
          over = false
          send({ type: 'user', message: { role: 'user', content: contentOf(text, images) } })
          emit({ type: 'turn.started' })
        },
        // Written mid-turn, Claude Code takes it in after the turn's next tool step (priority "next", its default).
        steer(id, text, images = []) {
          if (over) return emit({ type: 'steer.returned', id })
          const uuid = randomUUID()
          steers.set(uuid, id)
          send({ type: 'user', uuid, message: { role: 'user', content: contentOf(text, images) } })
        },
        unsteer(id) {
          const uuid = [...steers].find(([, steered]) => steered === id)?.[0]
          if (uuid === undefined || [...asked.values()].includes(uuid)) return
          asked.set(cancel(uuid), uuid)
        },
        interrupt() {
          interrupted = true
          send({ type: 'control_request', request_id: `interrupt-${++interruptCount}`, request: { subtype: 'interrupt' } })
        },
        respond(requestId, allow, message = 'The user denied this tool call.') {
          reply(requestId, (input) => (allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message }))
        },
        answer(requestId, answers) {
          const joined = answers && Object.fromEntries(Object.entries(answers).map(([q, picked]) => [q, picked.join(', ')]))
          reply(requestId, (input) =>
            joined
              ? { behavior: 'allow', updatedInput: { questions: input?.questions, answers: joined } }
              : { behavior: 'deny', message: DECLINED },
          )
        },
        close() {
          closed = true
          proc.closeStdin()
          proc.kill()
        },
      }
    },
  }
}

export const claudeCode = createClaudeCode()
