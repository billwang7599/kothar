import type {
  UsageWindow,
  ToolCapability,
  CoreModelRole as ApiCoreModelRole,
  ExtensionModelRole,
  Answers,
  Attachment,
  ChatEntry,
  ChatStatus,
  CompletionRequest,
  EngineEvent,
  McpServer,
  ExtensionAction,
  ExtensionMarketItem,
  ExtensionMarketKind,
  ExtensionSetting,
  ExtensionTone,
  ExtensionUse,
  ExtensionValues,
  ExtensionView,
  ExtensionWait,
  BuiltinIcon,
  SetupImportCommand,
  SetupImportServer,
  Usage,
  UsageTotals,
  LimitsReport,
  SpaceMessage,
} from '@kothar/extension-api'
import type { Asks } from './extension-asks.ts'

export type {
  SpaceMessage,
  ToolFrameRef,
  ExtensionMarketItem,
  ExtensionMarketKind,
  ExtensionModelRole,
  Answers,
  ChatEntry,
  ChatStatus,
  CompletionRequest,
  EngineEvent,
  EditDiff,
  DiffHunk,
  MemoryMessage,
  MessageKind,
  Question,
  ToolCapability,
  ToolKind,
  Usage,
  UsageRecord,
  UsageTotals,
  UsageWindow,
  UsageLimit,
  LimitsReport,
  ChatUsage,
  BuiltinIcon,
  PanelIcon,
  ChangeItem,
} from '@kothar/extension-api'

// A tool call's page as the window draws it: the extension's ToolFrame, with the call's input and the result the page gets.
export type ToolFramePage = {
  html: string
  label: string
  extension: string
  input: Record<string, unknown>
  result: unknown
  tool: { name: string; description?: string; inputSchema?: Record<string, unknown> }
  csp?: { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] }
  border?: boolean
}

// Kothar's own icons (BuiltinIcon), one list for every icon field; the UI draws each one.
export const ICONS = [
  'sliders',
  'book',
  'pulse',
  'checklist',
  'diff',
  'layers',
  'search',
  'terminal',
  'plug',
  'pin',
  'bookmark',
  'note',
  'globe',
  'sparkle',
  'bolt',
  'folder',
  'file',
  'chat',
  'clock',
  'star',
  'gauge',
  'tree',
  'brain',
  'refresh',
  'check',
  'collapse',
  'expand',
  'eye',
  'grip',
  'pencil',
  'maximize',
  'external',
] as const satisfies readonly BuiltinIcon[]
// And the list misses none of them.
const _everyIcon: readonly (typeof ICONS)[number][] = [] as BuiltinIcon[]
void _everyIcon
// What the UI gets for an icon field: a built-in name, or an extension's own icon (Extension.icons) as an SVG data URL,
// which it draws as a mask in the text's colour.
export type IconRef = BuiltinIcon | `data:image/svg+xml,${string}`

export interface EngineProcess {
  // The process group the machine started it in (its leader's pid), where the machine knows one (the local machine).
  pid?: number
  write(data: string): void
  closeStdin(): void
  // why: Kothar's own reason for stopping it, in plain words: its exit listeners get that in place of what it printed.
  kill(why?: string): void
  onStdout(listener: (chunk: string) => void): void
  onExit(listener: (code: number | null, stderrTail: string) => void): void
}

// Each path covers everything under it; one ending in * is a prefix (`auth.json.lock*`). readOnly wins over writable.
// own: a folder kept from every sandbox (keepFromSandbox) that this one alone may read and write: the session's key.
export type Sandbox = { writable: string[]; readOnly?: string[]; tmpDir?: string; own?: string }

export type SpawnOptions = { cwd: string; env?: Record<string, string>; sandbox?: Sandbox }

export interface Machine {
  canSandbox: boolean
  // Why it can't sandbox, in a short line for the user, when it knows (Linux: bubblewrap missing, too old or failing).
  whyNoSandbox?: string
  // No one is at a browser on this computer: Kothar runs as a server here, or a paired device asked. A sign-in that waits
  // for a browser to come back to this computer (a localhost redirect) would never finish, so an engine that has another
  // way (a device code) uses it.
  headless?: true
  spawn(command: string, args: string[], options: SpawnOptions): EngineProcess
  // slept in the result: it timed out, and the computer slept while it ran (machine.ts watchSleep).
  run(
    command: string,
    args: string[],
    options: SpawnOptions & {
      input?: string
      timeoutMs?: number
      onStdout?: (chunk: string) => void
      signal?: AbortSignal
    },
  ): Promise<{ code: number | null; stdout: string; stderr: string; slept?: true }>
  stopAll(): Promise<void>
}

// One set of thinking levels for every engine, cheapest first, named as Claude Code's --effort and pi's --thinking
// name them. Each adapter says which ones each of its models takes.
export const THINKING_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

export const THINKING_LABELS: Record<ThinkingLevel, string> = {
  off: 'Off',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

export const isThinkingLevel = (value: unknown): value is ThinkingLevel =>
  THINKING_LEVELS.includes(value as ThinkingLevel)

// thinking: the levels this model takes, when they differ from its engine's list; empty when it takes none.
export type ModelOption = { id: string; label: string; thinking?: ThinkingLevel[] }

export type EngineStatus = {
  installed: boolean
  signedIn: boolean
  detail?: string
  models?: string[]
  thinking?: ThinkingLevel[]
  // Per model id, the levels a model takes when they differ from `thinking` ([] when it takes none).
  modelThinking?: Record<string, ThinkingLevel[]>
  // What the engine runs with no model or level given. Only used to fill in the Chat model list when it has nothing
  // that can run, so what runs is always a row the user can see.
  defaultModel?: string
  defaultThinking?: ThinkingLevel
}

// An ACP agent the user added in Settings → Engines (settings.json `acpAgents`), run by the generic ACP adapter
// (adapters/acp-agent.ts). id: `acp-` and a slug of the name, fixed once added. args may hold {cwd}, the session's
// folder, for agents that take it as an argument. env: added to the agent's environment. writable: folders the agent
// may write besides its work folder while sandboxed (its own config or cache folder).
export type AcpAgent = { id: string; name: string; command: string; args: string[]; env: Record<string, string>; writable?: string[] }

export type EngineInfo = Omit<EngineStatus, 'models'> & {
  id: string
  // How the UI names the engine, e.g. "Claude Code"; the id when the adapter gives none.
  name?: string
  enabled: boolean
  models?: ModelOption[]
  steering?: boolean
  // An agent the user added (Settings → Engines → Add ACP agent), with what they typed, to edit or remove it.
  acp?: AcpAgent
  // The adapter's command that installs the engine (Adapter.install), shown while it isn't installed.
  install?: string
  // Whose AI it is and what it works with (Adapter.about), and what that command needs first (Adapter.needs).
  about?: string
  needs?: { name: string; url: string }
  // The adapter's command that updates it (Adapter.update), shown when it seems too old for Kothar.
  update?: string
  // The engine can make one-shot calls (Adapter.complete), so it can write memory summaries.
  completes?: boolean
  // Its sessions report the account's usage limits (Adapter.limits).
  limits?: true
  limitResets?: { url: string; name: string }
  // Typing /usage shows the account's plan limits (Adapter.usage). Without it, /usage says the engine reports none.
  usageCommand?: true
  // It runs models from a local server added under its accounts (Adapter.localModels).
  localModels?: true
}

export type SessionOptions = {
  cwd: string
  instructions: string
  accountDir?: string
  apiKey?: string
  // dir: a folder only this session can read (session-keys.ts), holding the token in its file `token`. An engine that
  // can take its key from a file takes it from there, not from its environment, which other processes can read.
  kotharMcp?: { url: string; token: string; dir?: string }
  mcpServers?: McpServer[]
  extraDirs?: string[]
  readFiles?: string[]
  model?: string
  thinking?: ThinkingLevel
  sandbox?: Sandbox
  // The turn may read but change nothing (an extension's TurnOptions): an engine with a read-only mode starts in it.
  // Kothar's sandbox and permission answers enforce it either way.
  readOnly?: boolean
  // The engine's built-in tools, by its own names, as Settings → Engines → Tools has them (engine-tools.ts): off ones
  // the engine must not offer, on ones it must (some engines leave a tool out unless named). Names the adapter
  // doesn't know may be in either list. Only for adapters with `tools`.
  tools?: { off: string[]; on: string[] }
  // Every built-in tool off (the Engine tools master switch): only MCP tools, Kothar's and extensions', are left.
  noTools?: boolean
  // The local model server the user added (Settings → Engines → Accounts → Local models), for adapters with `localModels`.
  localModels?: LocalModels
}

// A model on a local server (Ollama, LM Studio, llama.cpp's server, vLLM), as Kothar read it when the user clicked Save
// or Check again (local-models.ts). id: the server's own name for it. context: the tokens Kothar tells the engine it has.
// tools: whether it can call tools. gives: the server gives it only this many tokens, fewer than agents need and it
// takes; ownLimit: because of the model's own setting, not the server's.
export type LocalModel = { id: string; context: number; tools: boolean; gives?: number; ownLimit?: true }
// url: without a trailing slash or /v1. keyFile: the file with the server's key (0600), if it wants one. An adapter has the
// engine read it from there and sends it only to url, never putting it where agents or other processes can see it.
export type LocalModels = { url: string; keyFile?: string; models: LocalModel[] }

// Where an engine's built-in tool sits by default (Settings → Engines → Tools):
// - core: what the engine works with (commands, edits, reads, searches); on.
// - replaced: Kothar has its own version (workers for subagents, say); off while Kothar's version is on, else on.
// - outside: acts where Kothar can't see, stop or log it (schedules, notifications, publishing); off.
export type ToolGroup = 'core' | 'replaced' | 'outside'

// One of an engine's built-in tools as its adapter knows it. on: its default when it isn't the group's (a tool the
// engine itself leaves out unless named, or one Kothar has always kept off).
export type EngineToolSpec = { name: string; capability?: ToolCapability; group: ToolGroup; on?: boolean }

// One engine tool as Settings shows it (engine-tools.ts). defaultOn: what it is without the user's choice; saved: the
// user chose (on is that choice). replacedBy: who stands in for it while it's off by default, such as Workers. isNew:
// the engine reported it and its adapter doesn't know it.
export type EngineToolRow = {
  name: string
  capability?: ToolCapability
  group: ToolGroup
  isNew?: true
  defaultOn: boolean
  on: boolean
  saved?: true
  replacedBy?: string
}

// ≈tokens: the one estimate behind every token count Kothar shows (Settings → Tools and context, a space's folders panel), so
// they all match. Characters / 4, rounded up: no tokenizer, since each engine's model splits text its own way and this
// only needs to be close enough to compare.
// Why a send or a command is refused where the Machine can't sandbox (turn.ts): names the profile to pick, not a switch.
// Short enough for two lines of a toast; the FAQ names the other way out (a profile that allows edits outside). Shared so
// the app knows them and offers the shield's Allow all confirm beside them.
export const SANDBOX_REFUSAL = "Kothar can't sandbox engines on this system yet. Pick Allow all from the shield to run without it."
export const COMMAND_SANDBOX_REFUSAL = "Kothar can't sandbox commands on this system yet. Pick Allow all from the shield to run them without it."
/** Whether an error is one of those refusals, which Allow all would let through. */
export const refusedForSandbox = (error: string) => error === SANDBOX_REFUSAL || error === COMMAND_SANDBOX_REFUSAL

export const CHARS_PER_TOKEN = 4
export const estimateTokens = (text: string) => Math.ceil(text.length / CHARS_PER_TOKEN)
// A tool as the model sees it: its name, description and JSON input schema.
export const toolTokens = (tool: { name: string; description: string; schema: unknown }) =>
  estimateTokens(`${tool.name}\n${tool.description}\n${JSON.stringify(tool.schema ?? {})}`)
// "≈840", "≈1.2k", "≈12k".
export const formatTokens = (tokens: number) =>
  `≈${tokens < 1000 ? tokens : tokens < 10_000 ? `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${Math.round(tokens / 1000)}k`}`

// What a chat's sessions get before its first message, with ≈tokens (tool-cost.ts): Settings → Tools and context.
// An item without tokens isn't counted: an engine's built-in tools (the engine's own text, which Kothar can't see).
// block: an extension's block among the context items (Extension.contextInstructions), with its title and where it's
// counted: 'context' among the instructions, 'own' in a panel of the extension's own too, so Settings → Tools and
// context lists it by title. from: the extension's name.
export type ToolCostItem = {
  name: string
  description?: string
  tokens?: number
  group?: string
  block?: { title: string; counted: 'context' | 'own'; from: string }
  // An instruction part's author (Instructions section only): Kothar's core rules, the user's context items, or an
  // extension's text. Lets Settings → Tools and context sum Kothar's rules directly instead of by subtraction.
  source?: 'core' | 'context' | 'extension'
}
// source: context: the instructions Kothar joins (instructions.ts), item by item; kothar: Kothar's own tools; extension:
// one extension's tools (group: an MCP server's, say); engine: the engine's built-in tools, not counted.
// pending: what an extension will add tools from but hasn't listed yet (an MCP server not started): "not counted yet".
export type ToolCostSection = {
  id: string
  source: 'context' | 'kothar' | 'extension' | 'engine'
  label: string
  extension?: string
  tokens: number
  items: ToolCostItem[]
  pending?: string[]
}
// chat: whose sessions these are (the newest space); none when there's no chat yet. declared: every
// extension's own tools, on or off (its fixed ones, and for one that's on, those it makes for this chat).
export type ToolCost = {
  chat?: { id: string; name: string; engine: string; engineName: string }
  tokens: number
  sections: ToolCostSection[]
  declared: Record<string, ToolCostItem[]>
}

// Settings → Engines → Tools. enabled: the master switch for every engine. Per engine whose tools can be switched: its
// own master switch and its tools; the per-tool choices stay as saved while a master is off.
export type EngineToolsSettings = {
  enabled: boolean
  engines: { engine: string; name: string; enabled: boolean; tools: EngineToolRow[] }[]
}

export type ImageInput = { mimeType: string; base64: string }

export type CompleteOptions = CompletionRequest & {
  cwd: string
  model: string
  accountDir?: string
  apiKey?: string
  localModels?: LocalModels
  sandbox?: Sandbox
  // Called with what the call used, if the engine says (once per model it called).
  onUsage?: (usage: Usage) => void
}

export interface Session {
  prompt(text: string, images?: ImageInput[]): void
  interrupt(): void
  respond(requestId: string, allow: boolean, message?: string): void
  answer?(requestId: string, answers?: Answers): void
  // Steering: hands the running turn a message to take in at its next tool boundary. The session later emits
  // steer.landed (where it entered the turn) or steer.returned (not taken in) for the id. Only engines that can.
  steer?(id: string, text: string, images?: ImageInput[]): void
  // Asks the engine to drop a steered message it hasn't taken in: steer.returned once the engine says it did, never
  // before (the message may be sent again, edited), or steer.landed if the turn took it in first. May be asked again.
  unsteer?(id: string): void
  close(): void
}

// label: who it's signed in as (an email), or on engines with providers, the provider. plan: the subscription it's on,
// in the maker's words ("Claude Max"). note: why a login the engine has can't be used by Kothar's sessions, shown on its
// account row.
export type AccountStatus = { signedIn: boolean; label?: string; plan?: string; note?: string }

// noCode: the sign-in finishes on its own once the browser redirects back, with no code for the user to paste.
// userCode: a one-time code the user types into that page, finished from any browser (a device sign-in). It's shown and
// kept in memory only: never in a log, a chat or an error.
// instructions: the engine's words about that code, such as how long it works.
export type LoginEvent =
  | { type: 'url'; url: string; noCode?: boolean; userCode?: string; instructions?: string }
  | { type: 'done' }
  | { type: 'failed'; error: string }

// How an engine that signs in to more than one provider (model vendor) adds an account: per provider, each way it
// takes, a browser sign-in or an API key. Engines with one provider offer none.
// localSignIn: as Adapter.accounts.localSignIn, for this way alone.
export type AccountMethod = { id: string; label: string; kind: 'login' | 'apiKey'; localSignIn?: true }
export type AccountProvider = { id: string; name: string; group?: string; methods: AccountMethod[] }
export type AccountChoice = { provider: string; method: string }

export interface LoginFlow {
  submitCode(code: string): void
  cancel(): void
}

export interface Adapter {
  id: string
  name?: string
  detect(machine: Machine): Promise<EngineStatus>
  start(machine: Machine, options: SessionOptions, emit: (event: EngineEvent) => void): Session
  complete?(machine: Machine, options: CompleteOptions): Promise<string>
  imageInput?: boolean
  kotharMcp?: boolean
  // Its sessions have steer, so the UI can say Enter steers.
  steering?: boolean
  // Its sessions say where the account's usage limits stand (usage.updated), so Settings → Usage lists it.
  limits?: boolean
  // Where the engine's maker lets the user spend a free limit reset, which no engine does headless: the page Kothar
  // opens in the user's browser (asking first), and the maker's name ("Claude"). Kothar never acts on the page itself.
  limitResets?: { url: string; name: string }
  // The engine's own usage command, run on its own when the user types /usage: where the account's plan limits stand,
  // with no model call, memory, instructions or MCP servers. Resolves undefined when this account has no limits to
  // report (an API key); rejects with why it couldn't say (signed out, offline). Only ever run because the user asked.
  // An engine without one still answers /usage, with a card saying it reports no limits.
  usage?(machine: Machine, options: { cwd: string; accountDir?: string; apiKey?: string }): Promise<LimitsReport | undefined>
  // A terminal command that installs the engine, for the setup screen to show while detect finds none. It's the maker's
  // own, run as is by `kothar server engines install` (never with sudo); Kothar ships no engine.
  install?: string
  // For someone picking an engine: whose AI it is and the account it works with, in one short line.
  about?: string
  // What the install command itself needs first, and where to get it.
  needs?: { name: string; url: string }
  // A terminal command that updates it, for an engine too old to know the options Kothar starts it with.
  update?: string
  // The OSes the install command works on, as Node names them (process.platform). Without it, any.
  installOn?: string[]
  // What the engine knows about the user's own setup, from its files on the Machine, for bringing it into Kothar
  // (Import from your setup): recent project folders, MCP servers, skill folders and global instruction files. Read
  // only. Without it, the engine suggests nothing.
  userSetup?(machine: Machine): Promise<UserSetup>
  // The slash commands these project folders keep for the engine (Claude Code's .claude/commands), read only once the
  // user picked the folders to import, as they may be in a folder macOS guards.
  commandsIn?(machine: Machine, folders: string[]): Promise<SetupImportCommand[]>
  // The MCP servers these project folders keep for the engine (UserSetup.projectServers), read only once the user
  // picked the folders and ticked their servers.
  serversIn?(machine: Machine, folders: string[]): Promise<SetupServer[]>
  // The engine's built-in tools it knows, which Kothar can switch on and off per session (SessionOptions.tools,
  // noTools). Without it, the engine's tools can't be switched.
  tools?: EngineToolSpec[]
  // It runs models from a local server the user added (SessionOptions.localModels), whichever account is in use.
  // modelId: the engine's id for one of the server's models, as its model picker and sessions name it.
  localModels?: { modelId(id: string): string }
  accounts?: {
    status(machine: Machine, accountDir?: string): Promise<AccountStatus>
    // Without it, new accounts can only be API keys (an engine whose sign-in Kothar can't run, such as Antigravity CLI's).
    // No accountDir: the engine's own login (the Default account), signed in again where the engine keeps it.
    login?(machine: Machine, accountDir: string | undefined, emit: (event: LoginEvent) => void, choice?: AccountChoice): LoginFlow
    // Its sign-in page sends the browser back to localhost, so only a browser on this computer can finish it, and it has
    // no other way on a headless Machine.
    localSignIn?: true
    logout(machine: Machine, accountDir: string): Promise<void>
    apiKeys?: boolean
    // The providers an account can be for. Adding one then takes a provider and one of its methods.
    providers?(machine: Machine): Promise<AccountProvider[]>
    // Saves an API key in the account's folder the engine's own way. Without it, the core keeps the key and hands it
    // to sessions as apiKey.
    addApiKey?(machine: Machine, accountDir: string, key: string, choice?: AccountChoice): Promise<void>
  }
}

// Accounts have no names of their own: each is called by who it's signed in as, or the end of its key (accountName).
export type Account = {
  id: string
  kind: 'login' | 'apiKey'
  // The email it's signed in as, the provider on engines with providers, or "API key ••••1234".
  label?: string
  // The subscription it's on ("Claude Max"), when the engine says.
  plan?: string
  signedIn?: boolean
  note?: string
  // The provider it's for, on engines that offer providers.
  provider?: string
  // Where its usage limits stood when the engine last said (usage.updated), kept in usage.json in its folder.
  limits?: AccountLimits
  // A turn on it failed because its login expired or was refused (TurnErrorKind auth), even if the engine's own status
  // still says signed in. Kept until it's signed in again (account.signInAgain).
  expired?: true
}

// An account's usage-limit windows, one per kind, each with when the engine last reported on it (ISO), and when it last
// reported on any of them. An engine can go on about one window and say nothing of another, so each has its own time.
export type AccountWindow = UsageWindow & { at?: string }
export type AccountLimits = { windows: AccountWindow[]; at: string }

/** What an account is called everywhere: the email it's signed in as, or "API key ending 1234". */
export function accountName(account: Account): string {
  const keyEnd = account.kind === 'apiKey' && account.label?.match(/••••(\S+)$/)?.[1]
  if (keyEnd) return `API key ending ${keyEnd}`
  if (account.label) return account.label
  if (account.kind === 'apiKey') return 'API key'
  return account.id === 'default' ? 'Not signed in' : 'Signed-out account'
}

export type EngineAccounts = {
  engine: string
  active: string
  apiKeys: boolean
  // New accounts can't sign in through Kothar, only add API keys (Adapter.accounts without login).
  keysOnly?: true
  // A paired device says to sign in on the computer instead (Adapter.accounts.localSignIn).
  localSignIn?: true
  accounts: Account[]
  // userCode and instructions: as in LoginEvent. adding: a key being saved, with no link. away: no browser opens on the
  // computer Kothar runs on (Machine.headless). accountId: an account already saved being signed in again, rather than a
  // new one.
  login?: { accountId?: string; away?: true; url?: string; noCode?: boolean; userCode?: string; instructions?: string; error?: string; adding?: boolean }
  providers?: AccountProvider[]
  // On engines that run local models (Adapter.localModels): the server added, if any.
  local?: LocalModelsState
}

// A local model server as Settings shows it. url: the one saved, or being checked or added. models: the names the picker
// offers; noTools: those left out because they can't call tools. key: a key is saved with it. checking: Kothar is reading
// the server's models now. error: why the last check failed (what was saved before stays). needsKey: the server turned
// Kothar away for want of a key. short: the model the server gives the fewest tokens, when agents need more
// (LocalModel.gives).
export type LocalModelsState = {
  url?: string
  saved?: true
  ollama?: true
  models: string[]
  noTools?: string[]
  key?: true
  checking?: true
  error?: string
  needsKey?: true
  short?: { model: string; tokens: number; ownLimit?: true }
}

export const PERMISSION_DEFAULTS = {
  // Approve everything: no sandbox, and every permission request is answered yes, logins and keys included. While
  // it's on, the switches below are kept but not used.
  allowAll: false,
  editAnywhere: false,
  autoRunCommands: true,
  autoNetworkCommands: false,
  autoEnvCommands: false,
  autoFetch: true,
  // MCP tools from servers other than Kothar's own (which never ask) run without asking. Off by default, so chats
  // from before it behave as they did.
  autoMcp: false,
  // Reads and searches inside the space (its work folder, checkouts and context folders) run without asking. Only
  // matters while autoRead is off. Off by default, so chats from before it behave as they did.
  autoReadInSpace: false,
  autoRead: true,
}

export type PermissionSwitch = keyof typeof PERMISSION_DEFAULTS

export const PERMISSION_SWITCHES = Object.keys(PERMISSION_DEFAULTS) as PermissionSwitch[]

// A server the user trusts for ssh, scp, sftp and rsync: commands that reach only these run without asking, even with
// network commands asking, and may use the listed key. host: a name, optionally user@ in front and *. as its first part
// (any subdomain). key: an identity file (~/ or absolute); without one, no -i key is let through for the host.
export type SshHost = { host: string; key?: string }

// The switches (the nearest layer that sets one wins), and the allowed SSH hosts (every layer's lists add up).
export type PermissionSwitches = Partial<Record<PermissionSwitch, boolean>> & { sshHosts?: SshHost[] }

const sameSshHost = (a: SshHost, b: SshHost) => a.host === b.host && a.key === b.key

/**
 * The SSH hosts a chat trusts: every layer's list together (the chat's own, its space's, Settings'), nearest first,
 * each entry once. A list of its own adds to the ones above it; it can't take away a host Settings allows.
 */
export const sshHostsOf = (...layers: PermissionSwitches[]): SshHost[] => {
  const all: SshHost[] = []
  for (const layer of layers) for (const entry of layer.sshHosts ?? []) if (!all.some((e) => sameSshHost(e, entry))) all.push(entry)
  return all
}

export const switchedOn = (name: PermissionSwitch, ...layers: PermissionSwitches[]) =>
  layers.find((layer) => layer[name] !== undefined)?.[name] ?? PERMISSION_DEFAULTS[name]

// A permission profile: a named set of every permission switch, plus allowed SSH hosts, that a chat can be put on in
// one pick (the composer's chip, Settings' default for new spaces). Picking one writes its values
// onto the chat as the chat's own switches; it's not a separate permission engine. The built-in ones can't be edited;
// the user's own are kept in settings.json (permissionProfiles).
export type PermissionProfile = { id: string; name: string; switches: Record<PermissionSwitch, boolean>; sshHosts?: SshHost[] }
export type BuiltInProfileId = 'always-ask' | 'read-only' | 'allow-within-space' | 'allow-all'

const EVERY_SWITCH_OFF = Object.fromEntries(Object.keys(PERMISSION_DEFAULTS).map((name) => [name, false])) as Record<PermissionSwitch, boolean>

/**
 * The built-in profiles, in the order menus list them. Allow all sets only its own switch: the others are kept.
 * about is a promise about safety, so it says what runs unasked, never that something asks when a way round it doesn't:
 * the sandbox limits only writes, and engines may read without asking Kothar (permissions.test.ts holds it to decide).
 */
export const BUILT_IN_PROFILES: readonly { id: BuiltInProfileId; name: string; about: string; switches: Partial<Record<PermissionSwitch, boolean>> }[] = [
  {
    id: 'always-ask',
    name: 'Always ask',
    about:
      'Agents edit files in this space’s folders without asking. They ask before running commands, opening web pages or ' +
      'using connected services such as GitHub. Some engines also read files, or run commands that only read, without asking.',
    switches: EVERY_SWITCH_OFF,
  },
  {
    id: 'read-only',
    name: 'Read only',
    about:
      'Agents read files on this computer, open web pages and edit files in this space’s folders without asking. They ' +
      'ask before using connected services such as GitHub, or running commands that do more than read.',
    switches: { ...EVERY_SWITCH_OFF, autoRead: true, autoFetch: true },
  },
  {
    id: 'allow-within-space',
    name: 'Allow within space',
    about:
      'Agents edit files in this space’s folders, run commands, open web pages and use connected services such as GitHub ' +
      'without asking. Commands can change files only in this space and temporary folders. git push, curl and similar ask ' +
      'first, but a script can still go online, or read files anywhere, logins and keys included, without asking.',
    switches: { ...EVERY_SWITCH_OFF, autoReadInSpace: true, autoRunCommands: true, autoFetch: true, autoMcp: true },
  },
  {
    id: 'allow-all',
    name: 'Allow all',
    about: 'Nothing asks first. Agents can change any file, run commands and use your logins and keys.',
    switches: { allowAll: true },
  },
]
export const isBuiltInProfile = (id: string): id is BuiltInProfileId => BUILT_IN_PROFILES.some((p) => p.id === id)

/** A profile by id, built in or the user's; undefined once the user deleted it. */
export const profileOf = (id: string | undefined, custom: readonly PermissionProfile[] = []) =>
  id === undefined ? undefined : (BUILT_IN_PROFILES.find((p) => p.id === id) ?? custom.find((p) => p.id === id))

export const ASK_FIRST_COMMANDS = ['git push', 'npm publish', 'gh', 'curl', 'wget', 'ssh', 'scp', 'rsync']

export type ChatInfo = PermissionSwitches & {
  id: string
  name: string
  // The permission profile last picked for this chat (PermissionProfile id); absent once a switch is changed by hand.
  profile?: string
  // Why the chat is on Always ask: its profile was deleted. Shown until the user picks a profile or dismisses it.
  profileNotice?: string
  // The spaces it may message without asking though they're on Allow all, by id: Always allow on the card
  // (send-consent.ts). Only the user's click adds one.
  mayMessage?: string[]
  extension?: string
  parentId?: string
  worker?: boolean
  parentMessages?: number
  // A child an extension made with quiet: its reply goes to the extension's onTurnCompleted, not its parent's queue.
  quiet?: true
  // With quiet: its reply is also logged in its parent's transcript as a worker's report (quiet there too), for the
  // user to read, without being queued for the parent's agent or waking it.
  showReport?: true
  folders: string[]
  files: string[]
  // The engine the chat runs on. With `model` set, the two are the chat's own pick and stay put; without it, the core
  // keeps `engine` on whatever the chat's model list picks.
  engine: string
  // Always false: Kothar no longer archives. Kept for chat.json and extensions; see putAway.
  archived: boolean
  // Archived in 0.6.3 or before, and pinned too if it was: what its chat.json still says (put-away.ts).
  // used: the user has pinned or moved it here since, and only a message waiting for them keeps it so.
  putAway?: { archived: true; pinned?: true; used?: true }
  // Spaces only: pinned ones sit at the top of the sidebar, by `order`; the rest sort by when the user last wrote to them.
  pinned?: boolean
  // The unpinned ones' order, their group (an id in groups.json) and where a pinned one was among them are how 0.6.3
  // shows its sidebar: nothing here reads them, but they're kept right for going back to it.
  order?: number
  group?: string
  unpinTo?: UnpinSpot
  createdAt: string
  role?: ModelRole
  model?: string
  thinking?: ThinkingLevel
  workDir?: string
  // Other chats have worked in workDir too (extensions' chats, in 0.6.3 and before), so it isn't removed with this one.
  workDirShared?: true
  worktrees?: Record<string, Worktree>
  // General, just made from the Home chat (home-to-space.ts): what's still to do.
  upgrade?: { role?: true }
  // Spaces only: each worker's own branches, by worker id, while they run and until their changes are reviewed.
  workerBranches?: Record<string, WorkerBranch>
  // Spaces only: a shell script run in each worktree made for a worker, before its first turn (npm ci, copying .env).
  setupScript?: string
  // Workers only: 'own' works in worktrees of its own (worker-checkouts.ts); 'shared' (or absent, for workers from
  // before) in the space's checkouts. Set when the worker is made.
  checkout?: WorkerCheckout
  // The mode the user picked for a folder that isn't a git repo, by path: a folder of this chat's or one it inherits.
  // A folder without one takes the nearest chat above's, else DEFAULT_FOLDER_MODE (folder-modes.ts).
  folderModes?: Record<string, FolderMode>
  // Where agents edit a git folder, by path, when this chat picked it: a folder of its own or one it inherits. A folder
  // without one takes the nearest chat above's, else Settings → General (gitModeOf, folder-modes.ts).
  gitModes?: Record<string, GitMode>
  // When its last turn for the user ended (not one that only answered another space), and when the user last saw it (core
  // clock, ISO). Unread: such a turn ended since it was seen.
  doneAt?: string
  readAt?: string
  // Spaces only: each extension's spaceSettings as saved, by extension id.
  extensionValues?: Record<string, Record<string, unknown>>
  // Each extension's composer toggles as the user set them in this chat, by extension id, then toggle id.
  toggles?: Record<string, Record<string, boolean>>
  // The composer modes the latest message's turn runs in (modeKey, composer-toggles.ts), kept once it ends for whatever
  // carries that message on; an extension that turns one off (host.setToggle) takes it out.
  turnModes?: string[]
  // turnModes isn't the latest turn's: it runs only another space's question, and hasn't ended well (turn-queue.ts).
  asideTurn?: true
}

/** A removed folder or file brought back by Undo: its place in the chat's list, its switch and a folder's mode. */
export type ContextRestore = { index?: number; mode?: FolderMode }

/** Finished since the user last saw it; chats from before read state existed have no doneAt until their next turn. */
export const isUnread = (chat: Pick<ChatInfo, 'doneAt' | 'readAt'>) =>
  chat.doneAt !== undefined && (chat.readAt === undefined || chat.doneAt > chat.readAt)

// from: the branch the folder was on when it was checked out.
export type Worktree = { path: string; branch: string; from?: string }

// A worker's own checkout of one git folder (worker-checkouts.ts): its worktree and branch, the commit the branch was
// made from, and the space's branch it merges into.
// inPlace: made from a git folder edited in place, so it merges into whatever branch the folder itself has checked out.
// needsSetup: the space's setup script hasn't finished in it yet (it failed, was stopped, or Kothar quit), so it runs
// before the worker's next turn there.
export type WorkerRepo = { folder: string; path: string; branch: string; base: string; into: string; inPlace?: true; needsSetup?: true }
// What a worker changed in one repo, its own work only: files and lines (committed and not), its own commits (ones no
// other branch holds), and how many paths are uncommitted. A worker may move its worktree off its own branch, onto a
// branch it sends for review (a pull request), so the count is taken where its worktree really is:
// head: that branch (or the commit, when detached), only when it isn't the worker's own branch. Merge and Squash don't
//   apply then: its work goes in through that branch's review, and "done" removes its copy.
// from: the commit the count starts from: the parent of its oldest own commit, or with gh, where the branch leaves its
//   pull request's base. under: how many other branches, not yet in the space's branch, its work sits on top of.
// title: what it was sent as (the pull request's title, else its newest own commit's subject). pr: that pull
//   request's number. unpushed: own commits on no remote yet (moved worktrees only).
// leftOnBranch: commits on the worker's own branch that no other branch or remote holds, once its worktree moved off it.
export type WorkerRepoChanges = {
  folder: string
  files: number
  added: number
  removed: number
  uncommitted: number
  commits: number
  head?: string
  from?: string
  under?: number
  title?: string
  pr?: number
  unpushed?: number
  leftOnBranch?: number
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const earlier = (n: number) => `${n} earlier change${n === 1 ? '' : 's'}`

/**
 * What a worker changed in one repo, in plain words, as the user reads it under its report: no commits, branches or
 * folders' paths, save for commits on a branch nobody would otherwise look at.
 */
export function changeSummary(c: WorkerRepoChanges) {
  const lines = c.added || c.removed ? ` (+${c.added} −${c.removed})` : ''
  const changed = c.files ? `Changed ${plural(c.files, 'file')}${lines}` : 'Changed nothing'
  const loose = c.uncommitted ? `, ${c.uncommitted} not committed yet` : ''
  if (c.head !== undefined) {
    const n = c.leftOnBranch
    const left = n ? `${plural(n, 'commit')} ${n === 1 ? 'is' : 'are'} only on the branch it started on.` : ''
    if (left && !c.files && !c.commits) return left
    const as = c.title ? ` as “${c.title}”` : ''
    const on = c.under ? `, on top of ${earlier(c.under)} still waiting` : ''
    const unsent = c.unpushed ? ' Some of it isn’t sent yet.' : ''
    return `${changed}${loose}. Sent for review${as}${on}.${unsent}${left && ` ${left}`}`
  }
  if (c.under) return `${changed} in its own worktree${loose}, on top of ${earlier(c.under)} that aren’t its own, so it can’t be merged here.`
  return `${changed} in its own worktree${loose}.`
}

/** changeSummary for each repo, by its folder's name when there's more than one. */
export const changesSummary = (changes: WorkerRepoChanges[] = []) =>
  changes.map((c) => (changes.length > 1 ? `${c.folder.split('/').at(-1)}: ${changeSummary(c)}` : changeSummary(c)))

// The name a subagent's task gives it ("Name: COREDEAD. Goal: …", "bill wang. You are MEMSPLIT2. Never…" or
// "MEMSPLIT2: Bill wants…" → COREDEAD, MEMSPLIT2), if it gives one.
const givenName = (text: string) =>
  text.match(/^\s*Name:\s*([\p{L}\p{N}_-]+)\s*[.:]/u)?.[1] ??
  text.match(/\bYou are ([\p{L}\p{N}_-]+)/u)?.[1] ??
  text.match(/^\s*(\p{Lu}[\p{Lu}\p{N}_-]{2,}):\s/u)?.[1]

// A subagent's name longer than this is cut at the last word that fits, with an ellipsis.
export const SUBAGENT_NAME_MAX = 48

/**
 * The community extensions setup and Home's first welcome suggest, each with a switch, in this order: a short line
 * each, the first words of the extension's own manifest description (which runs to a paragraph), so it reads the same
 * everywhere. Shipped with Kothar, so showing them reads nothing from the network; only turning one on installs it
 * (market.installSuggested). The Marketplace has the rest.
 */
export const SUGGESTED_EXTENSIONS: readonly { id: string; name: string; repo: string; line: string }[] = [
  { id: 'git', name: 'Git', repo: 'billwang7599/kothar-git', line: "A Git tab for spaces with git folders: each checkout's branch, changes and pull request." },
  { id: 'notes', name: 'Notes', repo: 'billwang7599/kothar-notes', line: 'Markdown notes, shared with the spaces you pick.' },
  { id: 'deep-research', name: 'Research', repo: 'billwang7599/kothar-deep-research', line: 'Long research that ends in a cited report.' },
]
/**
 * The catalog's examples for extension authors (Hello, from kothar-sample-extension): the Marketplace lists them only in Debug
 * mode, so everyone else sees only extensions meant for use. One already installed still shows, as installed.
 */
export const EXAMPLE_EXTENSIONS: ReadonlySet<string> = new Set(['hello'])
export const isExample = (entry: Pick<CatalogEntry, 'kind' | 'id'>) => entry.kind === 'extension' && EXAMPLE_EXTENSIONS.has(entry.id)
// Subagents named before names were cut at words had their task cut at this many characters, often mid-word.
const OLD_NAME_CUT = 40

/**
 * A subagent's short name, from its task or the name it was given: the name the task gives it ("COREDEAD"), else the
 * text on one line, cut after the last whole word that fits, never mid-word. The chat, its report, the Changes tab and
 * the merge all say this. cut: only then is there more to read (the whole text, in a hint).
 */
export function subagentName(text: string): { name: string; cut: boolean } {
  const given = givenName(text)
  if (given) return { name: given, cut: false }
  let whole = text.replace(/\s+/g, ' ').trim()
  // An old name, cut mid-word at OLD_NAME_CUT: its last, maybe partial, word goes.
  if (whole.endsWith('…') && whole.length <= OLD_NAME_CUT + 1 && whole.length > OLD_NAME_CUT - 4) {
    const space = whole.lastIndexOf(' ')
    if (space > 0) return { name: `${whole.slice(0, space).replace(/[\s.,;:·–—-]+$/, '')}…`, cut: true }
  }
  if (whole.length <= SUBAGENT_NAME_MAX) return { name: whole, cut: false }
  // Up to the last space that fits; one long word with no space to cut at is cut itself rather than dropped.
  const room = whole.slice(0, SUBAGENT_NAME_MAX + 1)
  const space = room.lastIndexOf(' ')
  whole = (space > 0 ? room.slice(0, space) : whole.slice(0, SUBAGENT_NAME_MAX)).replace(/[\s.,;:·–—-]+$/, '')
  return { name: `${whole}…`, cut: true }
}

// What the user did with a subagent's changes once it reported, as its report card says it once its branches are gone
// (a kept one's stay, and its review bar says so; Done leaves work already sent for review, which its summary says).
export type WorkerReviewed = { action: 'merge' | 'squash' | 'discard'; into?: string[] }
export function reviewedWords({ action, into = [] }: WorkerReviewed) {
  const where = [...new Set(into)].join(', ')
  if (action === 'discard') return 'Discarded'
  const done = action === 'merge' ? 'Merged' : 'Squashed'
  return where ? `${done} into ${where}` : done
}

// A worker's branches, kept on its space (ChatInfo.workerBranches) since the worker goes once it reports. working: the
// worker runs; review: it's gone (or a restart cut it off) and its changes wait for Merge, Squash, Discard or Keep;
// kept: the user left them.
export type WorkerBranchState = 'working' | 'review' | 'kept'
export type WorkerBranch = {
  name: string
  createdAt: string
  state: WorkerBranchState
  repos: WorkerRepo[]
  changes?: WorkerRepoChanges[]
}

/**
 * Where a pinned space sat before it was pinned, among the spaces of its group (or the ungrouped ones): the ids of the
 * spaces just above and just below it, nearest first (up to UNPIN_NEIGHBOURS each), and its index there. Neighbours
 * stay right when other spaces move, so Unpin goes next to the nearest one still in that place, and to the index only
 * when none is.
 */
export type UnpinSpot = { above: string[]; below: string[]; index: number }
export const UNPIN_NEIGHBOURS = 5

/** The space every install starts with, General: Home's message box writes to it unless told otherwise. */
export const FIRST_SPACE_ID = 'main'

/** What the menu and the core say when the last space would go. */
export const LAST_SPACE = 'This is your only space. Make another one first.'

/** Whether deleting this space would leave none to work in: Home's message box always needs one to write to. */
export function isLastSpace(space: Pick<ChatInfo, 'id' | 'parentId' | 'extension'>, chats: Iterable<Pick<ChatInfo, 'id' | 'parentId' | 'extension'>>): boolean {
  if (space.parentId !== undefined || space.extension) return false
  for (const other of chats) if (other.id !== space.id && other.parentId === undefined && !other.extension) return false
  return true
}

/** How `order` sorts spaces, as the pinned ones are: those without one first (newest first), then by it. */
export function bySpaceOrder(a: Pick<ChatInfo, 'pinned' | 'order' | 'createdAt'>, b: typeof a): number {
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
  if ((a.order === undefined) !== (b.order === undefined)) return a.order === undefined ? -1 : 1
  return (a.order ?? 0) - (b.order ?? 0) || b.createdAt.localeCompare(a.createdAt)
}

type Dated = Pick<ShownChatInfo, 'wroteAt' | 'doneAt' | 'createdAt'>
/** When the user last wrote to a space, which sorts and dates it everywhere. A core from before wroteAt is guessed at. */
export const lastWritten = (space: Dated): string => space.wroteAt ?? space.doneAt ?? space.createdAt

/** The sidebar's order: pinned spaces first, in the user's own order, then the last written to. at: other dates to go by. */
export const bySidebar = <Space extends Dated & Pick<ChatInfo, 'pinned' | 'order'>>(at: (space: Space) => string = lastWritten) => (a: Space, b: Space): number => {
  if (a.pinned || b.pinned) return bySpaceOrder(a, b)
  const [x, y] = [at(a), at(b)]
  return x === y ? b.createdAt.localeCompare(a.createdAt) : x < y ? 1 : -1
}

// terminal: the app Open in Terminal uses, absent for automatic; terminals: the ones the user can pick, only where
// there's a choice (macOS). editor: what a code or text file link opens with, absent for the system's default app
// ('terminal' opens the terminal at its folder, 'custom' runs editorCommand). editors: the installed editors Kothar
// knows. openWith: what other files open with (OpenWith); openWithApps: the apps each of its rows can pick, by row key
// ('pdf', 'image', 'other', or an added '.md'), only on macOS and once LaunchServices has answered; chooseApp: Other
// app… can ask for any app (macOS).
export type WorkFolder = PermissionSwitches & {
  path?: string
  defaultPath: string
  canSandbox: boolean
  terminal?: string
  terminals?: { id: string; name: string }[]
  editor?: string
  editorCommand?: string
  editors?: { id: string; name: string }[]
  openWith?: OpenWith
  openWithApps?: Record<string, OpenWithApp[]>
  chooseApp?: true
  // The largest attachment in bytes, 0 for no limit; absent, DEFAULT_ATTACHMENT_LIMIT (attachmentLimitOf).
  attachmentLimit?: number
  // The user's own permission profiles (Settings → Permissions → Profiles), and the one a new space starts on.
  profiles?: PermissionProfile[]
  defaultProfile?: string
  // Settings → General → More → Where agents edit: the default for every git folder (GitMode). Absent from an older core,
  // which always checks git folders out.
  gitMode?: GitMode
  // The one-time notice that an older install moved to In the folder, until dismissed (gitMode.dismissNotice): kept is
  // how many spaces stayed on their copy, since it held work.
  gitModeNotice?: { kept: number }
  // Extensions that left Kothar for the Marketplace (moved-out.ts), still to offer to an older install that had them
  // on: until each is installed or dismissed (movedOut.dismiss).
  movedOut?: { id: string; name: string; repo: string }[]
  // Settings → Appearance → Show token counts: true while ≈token counts show; absent while hidden (the default).
  showTokens?: true
  // Settings → General → More → Debug mode: true while background errors that retry on their own show; absent
  // while off (the default).
  debugMode?: true
  // Settings → Permissions → Spaces can see each other: true while off (spaces reach only their own subagents); absent
  // while on (the default).
  spacesApart?: true
  // First-run setup, from settings.json: done once gone through to the end; extensions, what the user did with
  // community extensions there. Absent in an empty main folder, so setup shows.
  setup?: FirstRunState
}

export type FirstRunState = { done?: true; extensions?: 'on' | 'installed' }
// What setup tells the core: gone through to the end, or community extensions turned on, off or one installed.
export type SetupNote = 'done' | 'on' | 'off' | 'installed'

// Settings → General → Open files with, past Code and text files: each row an .app's path, absent (or 'system' in an
// added type) for the system's default app. types: rows the user added for one file type ('.md'), in the order added,
// which beat every other row, Code and text files included.
export type OpenWith = { pdf?: string; image?: string; other?: string; types?: Record<string, string> }
export type OpenWithApp = { path: string; name: string }

// Layers nearest first: a chat, the chats above it, then the work folder's defaults.
// Allow all drops the sandbox too.
export const allowsAll = (...layers: PermissionSwitches[]) => switchedOn('allowAll', ...layers)
export const editsAnywhere = (...layers: PermissionSwitches[]) => allowsAll(...layers) || switchedOn('editAnywhere', ...layers)

// Kothar's own model roles: Chat, and Workers for every worker no role names. Extensions declare more
// (Extension.modelRoles), such as Plan's 'planning' and Deep Research's 'searching'; a role is any of these ids.
export const CORE_MODEL_ROLES = ['chat', 'workers'] as const
export type CoreModelRole = (typeof CORE_MODEL_ROLES)[number]
export type ModelRole = string
// The extension API names the same core roles; this fails to compile if the two lists drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export const ROLES_MATCH_EXTENSION_API: Same<CoreModelRole, ApiCoreModelRole> = true

export const ROLE_NAMES: Record<CoreModelRole, string> = {
  chat: 'Chat',
  workers: 'Subagents',
}

// A role's id is lowercase letters, digits and dashes, starting with a letter.
export const MODEL_ROLE_ID = /^[a-z][a-z0-9-]*$/

// One entry in a role's model list: a model on an engine, and the thinking level it runs at there. `thinking` is left
// out only for a model that takes no levels, or until its engine has said which it takes.
export type ModelRow = { engine: string; model: string; thinking?: ThinkingLevel }

// One list per role, shared by every engine; a list can mix engines. Chat and Workers are always there; an extension's
// role has its list once the user saved one, and keeps it while the extension is off.
export type ModelLists = { chat: ModelRow[]; workers: ModelRow[] } & Record<string, ModelRow[]>

export const NO_LISTS: ModelLists = { chat: [], workers: [] }

/** The thinking levels a model takes: its own list if its engine gives one, else the engine's. */
export const levelsOf = (engine: EngineInfo | undefined, model?: string): ThinkingLevel[] =>
  engine?.models?.find((m) => m.id === model)?.thinking ?? engine?.thinking ?? []

/** The level among `levels` nearest to `level`, the cheaper one on a tie; undefined when there are none. */
export function snapLevel(level: ThinkingLevel, levels: readonly ThinkingLevel[]): ThinkingLevel | undefined {
  const at = THINKING_LEVELS.indexOf(level)
  const distance = (l: ThinkingLevel) => Math.abs(THINKING_LEVELS.indexOf(l) - at)
  return [...levels].sort((a, b) => distance(a) - distance(b) || THINKING_LEVELS.indexOf(a) - THINKING_LEVELS.indexOf(b))[0]
}

/** The level a model runs at when nothing names one: what its engine runs with no flag, else medium, snapped. */
export const defaultLevel = (engine: EngineInfo | undefined, model?: string) =>
  snapLevel(engine?.defaultThinking ?? 'medium', levelsOf(engine, model))

// What a chat runs now: the engine, model and thinking level the core picked for it (models.ts). The core sends it
// with every chat and never saves it; it's absent when nothing can run.
export type Run = { engine: string; model: string; thinking?: ThinkingLevel }

// One of an extension's prompts, for its Settings page: where it goes ('tool': a tool's description, tool names it), its
// default and the text sent now. edited: the user changed it; updatedDefault: the default changed since they did.
export type PromptInfo = {
  id: string
  label: string
  where: 'instructions' | 'message' | 'background' | 'tool'
  tool?: string
  description?: string
  // The setting it's drawn under in Settings (ExtensionPrompt.setting).
  setting?: string
  default: string
  text: string
  edited?: true
  updatedDefault?: true
}

// Settings → Agents › Subagents: whether agents may start workers (spawn_subagent), how many one chat runs at once (-1:
// no limit; extensions' workers count too), and the instructions chats that may start them get.
// ownCheckouts: whether a new worker gets worktrees of its own, unless its spawn says otherwise (default on).
// pickModels: agents may name a model for each subagent they start (spawn_subagent's model), off by default.
export type WorkersSettings = { start: boolean; limit: number; ownCheckouts: boolean; pickModels: boolean; instructions: PromptInfo }

export type WorkerCheckout = 'own' | 'shared'
export const MAX_SETUP_SCRIPT = 20_000

export type ExtensionInfo = {
  id: string
  name: string
  description: string
  // Its one short line for its row in Settings → Extensions (Extension.summary); left out when it sets none.
  summary?: string
  // Its docs page (Extension.docs), an http(s) address; left out when it sets none or something else.
  docs?: string
  enabled: boolean
  settings: ExtensionSetting[]
  values: ExtensionValues
  setup?: SetupState
  // Its extra download, while the user should hear of it (setup-notices.ts); absent while a first check runs.
  setupNotice?: SetupNotice
  // What it still needs from the user before it works, while it's on (Extension.needs), such as "Needs the Chrome
  // extension".
  needs?: string
  // The extension's own part of its Settings page (Extension.settingsView), as drawn now, or why it couldn't be;
  // advanced: it goes in the page's More fold.
  settingsView?: { view?: ExtensionView; error?: string; advanced?: true }
  // The Marketplace tab it fills (Extension.marketplace): its kind always, and its rows while it runs, or why they
  // couldn't be listed; uninstall: the Marketplace's Uninstall works on its rows; add: its Add button, while it runs.
  market?: { kind: ExtensionMarketKind; items?: ExtensionMarketItem[]; error?: string; empty?: string; uninstall?: true; add?: { label: string; item: string; hint?: string }; offer?: { text: string; action?: string } }
  loadError?: string
  // It has a chat of its own. A setup can't leave it out of that chat, so setup forms don't list it.
  ownsChat?: boolean
  // Part of Kothar (Extension.alwaysOn, such as Skills): always on, with no switch. Settings lists it first,
  // under Part of Kothar, with no switch.
  alwaysOn?: true
  // Its prompts the user can edit (Extension.prompts, and each tool's description), as sent now.
  prompts?: PromptInfo[]
  // It adds instructions the user can't edit: an instructions hook (or a memory's) with no 'instructions' prompt.
  fixedInstructions?: boolean
  // The extensions it can't run without (Extension.requires), and, while one of them is off, why it doesn't run
  // ("Needs the Browser extension"): the switch shows greyed out with it.
  requires?: string[]
  blocked?: string
  // Settings greyed out because an extension they need is off, by key, with why (ExtensionSetting.requires).
  blockedSettings?: Record<string, string>
  // A built-in extension's uses, read from the fields it sets (a community one's are community.uses). Settings doesn't
  // show a part of Kothar's: it ships with the app, so there's nothing to vet.
  uses?: ExtensionUse[]
  // The model roles it declares (Extension.modelRoles), each a list in Settings → Models; only while it runs.
  modelRoles?: ExtensionModelRole[]
  // Its one-off upgrades (Extension.upgrades), for its sidebar tab's notice and its Settings page; left out when it
  // declares none or is off.
  upgrade?: UpgradeInfo
  // A community extension: installed in the garage from the marketplace or a folder, and what it says it uses. running:
  // the version this run of Kothar loaded, if any.
  community?: {
    version: string
    author: string
    uses: ExtensionUse[]
    // Its manifest says it keeps running while it's on (ExtensionManifest.background).
    background?: true
    source: 'marketplace' | 'local'
    repo?: string
    // The release installed (marketplace).
    tag?: string
    path?: string
    running?: string
    // The installed version is on its way in without a restart (extension-swap.ts).
    switching?: ExtensionSwitching
    // An update takes this version's place without a restart, once it isn't busy.
    updatesLive?: true
    // The version the user last turned on, as Kothar recorded it; an extension runs only as those exact files.
    approved?: { version: string; uses: ExtensionUse[]; tag?: string; background?: true }
    // Why it was turned off at startup: its files aren't the ones the user turned on.
    held?: string
    // It never finished starting the last time it ran, so it was turned off: until the user turns it on again, or
    // another version is installed. Both this and held when its files changed as well.
    froze?: true
  }
}

// An extension's one-off upgrades as the UI shows them (extension-upgrades.ts):
// - current: nothing waits ("Up to date").
// - available: title (the waiting upgrades' titles) waits for Update; muted: the user said Not now to this version, so
//   only Settings offers it.
// - running: progress, the extension's own short line, if any.
// - failed: error, with Try again.
// - done: title is what it did ("Learned rules sorted into topics"); undo: it can be put back.
export type UpgradeInfo =
  | { status: 'current' }
  | { status: 'available'; version: number; title: string; muted?: true }
  | { status: 'running'; title: string; progress?: string }
  | { status: 'failed'; version: number; title: string; error: string; muted?: true }
  | { status: 'done'; title: string; undo?: true }

// What the user did with an extension's upgrade: run it (Update, Try again), decline its version (Not now), undo
// what it did, dismiss "Updated", or saw "Updated" (it goes at the next start).
export const UPGRADE_ACTIONS = ['run', 'decline', 'undo', 'dismiss', 'seen'] as const
export type UpgradeAction = (typeof UPGRADE_ACTIONS)[number]

// A community extension's installed version on its way in, without a restart. waitsFor: what the version that runs is in
// the middle of, in words that finish "Updates when …"; without it, it's loading or starting now.
export type ExtensionSwitching = { waitsFor?: string }

// A community extension whose code in this run of Kothar doesn't match what the settings ask for, and which only a
// restart can change: start (on, can't be loaded while Kothar runs), update (loaded, then updated or reinstalled), stop
// (off or uninstalled, but it may have left something running).
export type RestartChange = { id: string; name: string; change: 'start' | 'update' | 'stop' }

// What waits for a restart, and whether this Kothar can restart itself (the desktop app, or npm run dev's core).
// Whether Kothar can reach the internet (connectivity.ts), from the OS and from network errors, never a probe. reason:
// 'os' when the computer says it's offline, 'errors' when it says online but the network failed Kothar's last calls.
// since: when it went offline.
export type Connectivity = { offline: boolean; reason?: 'os' | 'errors'; since?: string }

export type RestartState = { changes: RestartChange[]; canRestart: boolean }

export type SetupState = {
  description: string
  status: 'checking' | 'missing' | 'installing' | 'ready'
  message?: string
  progressText?: string
  progress?: number
  error?: string
  // What it downloads, in a few words (ExtensionSetup.summary): "yt-dlp and Whisper, about 300 MB".
  summary?: string
}

/**
 * An extension's extra download the user should hear of, as its card in the Inbox (setup-notices.ts). why: 'missing',
 * it isn't there; 'outdated', it's there, but what it was used for just failed and a newer one may fix that. line: that
 * in a few words. needed: an agent just needed it, and what for. failed: the last download did. unseen: a quiet mark on
 * the Inbox's row until the user has seen it. ask: they just turned the extension on, so the window asks once.
 */
export type SetupNotice = { why: 'missing' | 'outdated'; line: string; needed?: string; failed?: true; unseen?: true; ask?: true }

/** What settings.json keeps of one extension's extra download (setup-notices.ts). */
export type SavedSetupNotice = {
  // Turned on, and its first check since then hasn't finished: it may not be loaded yet.
  turnedOn?: true
  // The user said Not now to this; it stays hidden until an agent needs it.
  notNow?: SetupNotice['why']
  // The Inbox showed them this one, or they answered it, so it leaves no mark on the Inbox's row again.
  seen?: SetupNotice['why']
  // An agent needed it since; the text is what for, '' when the extension didn't say.
  needed?: string
  // What's there may be out of date: its name and what failed, as the extension says them.
  outdated?: { what?: string; needed: string }
  // When its last download or update ended well (ISO).
  freshAt?: string
}

export function settingProblem(setting: ExtensionSetting, value: unknown) {
  if (setting.type === 'select') {
    if (setting.options.some((option) => option.value === value)) return undefined
    return `must be one of: ${setting.options.map((option) => option.label).join(', ')}`
  }
  if (setting.type === 'boolean') return typeof value === 'boolean' ? undefined : 'must be on or off'
  if (setting.type === 'text') return typeof value === 'string' ? undefined : 'must be text'
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number'
  if (setting.empty && value === setting.empty.value) return undefined
  if (setting.integer && !Number.isInteger(value)) return 'must be a whole number'
  if (setting.min !== undefined && value < setting.min) return `must be at least ${setting.min}`
  if (setting.max !== undefined && value > setting.max) return `must be at most ${setting.max}`
}

export type MemorySettings = { engine?: string; model?: string }

// Each engine's cheap model, newest first: Claude's Haikus, then Codex's Lunas. Summaries run on the first one an
// engine that's on offers, unless the user picks another (Settings → Engines → More → Summaries).
export const SUMMARY_MODELS = ['claude-haiku-5-5', 'claude-haiku-4-5', 'gpt-6-luna', 'gpt-5.6-luna']

export type SummaryPick = {
  // What summaries run on now; both absent when no engine that's on can write them.
  engine?: string
  model?: string
  // The cheapest model an engine that's on offers, what runs when nothing is picked.
  cheapest: { engine?: string; model?: string }
  // The saved pick can't run (its engine is off or can't make one-shot calls, or the model is gone), so the cheapest
  // runs instead.
  unavailable?: true
}

/** The engine and model that write memory summaries: the saved pick while it can run, else the cheapest available. */
export function summaryPick(engines: readonly EngineInfo[], saved: MemorySettings = {}): SummaryPick {
  const writes = (e?: EngineInfo): e is EngineInfo => e?.enabled === true && e.completes === true
  const cheapOf = (e: EngineInfo) =>
    SUMMARY_MODELS.map((id) => e.models?.find((m) => m.id === id || m.id.endsWith(`/${id}`))?.id).find(Boolean)
  const first = engines.find((e) => writes(e) && cheapOf(e))
  const cheapest = first ? { engine: first.id, model: cheapOf(first) } : {}
  if (saved.engine === undefined) return { ...cheapest, cheapest }
  const engine = engines.find((e) => e.id === saved.engine)
  // An engine whose models aren't listed yet (still detecting) keeps the saved model.
  const offers = (model: string) => !engine?.models || engine.models.some((m) => m.id === model)
  if (writes(engine) && (saved.model === undefined || offers(saved.model))) {
    const model = saved.model ?? cheapOf(engine)
    return { engine: engine.id, ...(model && { model }), cheapest }
  }
  return { ...cheapest, cheapest, unavailable: true }
}

export type ContextSection = 'agents' | 'folders' | 'files'

export const GLOBAL_CONTEXT = 'global'

export type ContextItem = {
  section: ContextSection
  path: string
  from: string
  text: string
  binary?: boolean
  // Folders only: a git repo checked out in the work folder (gitMode 'worktree').
  git?: true
  // Folders only: a git repo with commits, and where agents edit it. 'worktree' also sets git (checked out); 'folder'
  // makes it a folder agents edit in place, with mode 'edit' like any other.
  gitMode?: GitMode
  // Folders only: a git repo with no commits yet. It isn't checked out (git isn't set): it has a mode like any folder
  // until its first commit.
  unborn?: true
  // Folders that aren't git repos: how agents may write in it, and why they can't when Kothar refuses the mode.
  mode?: FolderMode
  blocked?: string
  // Set to Work on a copy, once the copy is made: its path in the work folder.
  copy?: string
  // Folders and files, and linked files: gone from disk, or no longer the kind it was added as, so agents don't get it.
  missing?: true
  // Instructions files and files: it's there but can't be read just now, so its text is empty and agents are told.
  unreadable?: true
  // A missing folder only: its path with ~ for the user's home, and its worktree in the work folder, if it has one.
  was?: string
  worktree?: string
  // An instructions file of another app's (~/.claude/CLAUDE.md), linked for every chat by Import from your setup: read
  // live and read-only (Settings.linkedInstructions).
  linked?: true
  // Folders only: the instruction files at the folder's root (FOLDER_INSTRUCTION_FILES, in that order, then Cursor's
  // always-applied rules) that exist, each read-only and read fresh every session. Unset on an item built before these
  // existed: then text is the folder's AGENTS.md.
  instructions?: FolderInstruction[]
  // ≈tokens it adds to every message (estimateTokens, of the text the session gets).
  tokens?: number
}

/** The instruction files a folder's root may hold, in the order agents get them. Kothar reads each; engines don't. */
// CLAUDE.local.md: Claude Code's personal one, kept out of git; .cursorrules: Cursor's older single file. Cursor's
// .cursor/rules/*.mdc that apply always come after these (context.ts).
export const FOLDER_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md', 'GEMINI.md', '.cursorrules'] as const

// Where a folder keeps Cursor's rules; each .mdc file there whose front matter says alwaysApply: true is read too.
export const CURSOR_RULES_DIR = '.cursor/rules'

/**
 * One instruction file at a folder's root. sameAs: the name of an earlier file it's a link to or a byte-for-byte copy
 * of, so agents get that one only (its text is then empty).
 */
export type FolderInstruction = {
  // The file's path in the folder: one of FOLDER_INSTRUCTION_FILES, or .cursor/rules/<name>.mdc.
  name: string
  path: string
  text: string
  sameAs?: string
  // It's there but can't be read just now, so its text is empty and agents are told.
  unreadable?: true
  // ≈tokens it adds to every message (estimateTokens); none for one that's sameAs another.
  tokens?: number
}

/** A file the agents changed in a folder's copy. conflict: the original changed since the copy was made. */
export type CopyChange = { path: string; kind: 'added' | 'changed' | 'deleted'; conflict?: true }

/**
 * Where agents edit a git folder. folder: in the folder itself, on whatever branch it's on, like Claude Code; a space's
 * subagents share it. worktree: on a kothar/<space> branch checked out in the work folder (design rule 10), each
 * subagent on its own branch when Settings → Subagents says so, merged back after review.
 */
export const GIT_MODES = ['folder', 'worktree'] as const
export type GitMode = (typeof GIT_MODES)[number]
// A new install edits in place; a garage from before the setting keeps worktrees (settings-file.ts writes it).
export const NEW_INSTALL_GIT_MODE: GitMode = 'folder'
export const EARLIER_GIT_MODE: GitMode = 'worktree'

/**
 * How agents may write in an attached folder that isn't a git repo. edit: in the folder itself, inside the sandbox.
 * copy: in a copy the core makes in the work folder, which the user copies back. readOnly: nowhere. Git folders are
 * checked out in the work folder instead (design rule 10).
 */
export const FOLDER_MODES = ['edit', 'copy', 'readOnly'] as const
export type FolderMode = (typeof FOLDER_MODES)[number]
export const DEFAULT_FOLDER_MODE: FolderMode = 'edit'

const BINARY_SNIFF_BYTES = 8192

export const looksBinary = (bytes: Uint8Array) => bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)

// A folder an engine worked in, and when it last did (an ISO time).
export type RecentFolder = { path: string; at: string }

// Why an MCP server found in another app's setup may not work once copied into Kothar, for Import to say inline.
// token: it reads a key or token Kothar won't have (an empty or placeholder value, or one taken from the user's shell);
// signIn: a remote server with no key set, which will likely ask the user to sign in; program: what it runs isn't
// installed (or isn't on Kothar's PATH).
export type SetupAttention = { kind: 'token' | 'signIn' | 'program'; text: string }

// An MCP server set up in another app (UserSetup.mcpServers), as its config file has it (the extension API's
// SetupImportServer). attention is filled in by Import, not adapters.
export type SetupServer = SetupImportServer & { attention?: SetupAttention[] }

// A folder of skills (one subfolder with a SKILL.md each) another app reads, and how many it holds now.
export type SetupSkills = { path: string; count: number }

// A global instruction file another app gives every session of its own (~/.claude/CLAUDE.md), and its size.
export type SetupInstructions = { path: string; bytes: number }

// What an app has set up that Import doesn't bring over, counted so it can say so: permission rules that let things
// run without asking (Kothar uses its own permissions), hooks (commands it runs on events; never run by Kothar), and
// subagent definitions (Kothar's subagents have none). Counts only; nothing of them is read into Kothar.
export type SetupLeft = { kind: 'permissions' | 'hooks' | 'agents'; count: number }

// Adapter.userSetup's answer: what the engine's own files say about the user's setup. recentFolders: where its sessions
// ran lately, newest first, from its session history (only each session's working folder and time; adapters/history.ts).
// mcpServers, skills, instructions: its MCP servers, skill folders and global instruction files (adapters/setup.ts).
// Every read is a config file under the user's home config folders, never a project folder.
export type UserSetup = {
  recentFolders?: RecentFolder[]
  mcpServers?: SetupServer[]
  skills?: SetupSkills[]
  instructions?: SetupInstructions[]
  // Claude Code's own slash commands (~/.claude/commands), offered as skills.
  commands?: SetupImportCommand[]
  left?: SetupLeft[]
  // The file, inside a project folder, where the engine keeps that project's own MCP servers (Claude Code's
  // .mcp.json). Import offers it as one tick beside the other apps' (DetectedSetup.projectServers); Adapter.serversIn
  // reads it, only from the folders picked and only on Import.
  projectServers?: string
}

// Import from your setup → Bring what your old agent knows: a prompt the user pastes into their old agent, and what
// Kothar read from its answer (carryover.parsed, carryover.ts), by the prompt's fixed headings and with no model call.
// from: the app's name, as its answer gave it; about and rules: one line each, both appended to the global AGENTS.md
// when picked; permissions: shown only, never applied; projects: the folders that exist, offered with Projects;
// missing: the folders it named that don't; secrets: how many lines were dropped as keys or tokens; unparsed: the whole
// answer (secrets dropped) when it had none of the headings, which the user may add to AGENTS.md as it is.
export const CARRYOVER_PROMPT = `I'm moving to a new coding agent app and want to bring over what you know about me and how I work. Use what you already know: your memory, my saved instructions, your settings and our past work. You may read your own instruction or settings files if that helps, but change nothing.

Reply with only this, in plain Markdown, keeping the headings exactly as written:

# From: <your app's name, such as Claude Code>

## About me
- <a fact about me: my role, languages and stack, the projects I work on, how I like answers>

## Rules
- <a standing instruction or preference I gave you: always or never do something, style, workflow>

## Permissions
- <something I let you do without asking: a command, a folder, network access>

## Projects
- <the absolute path of a folder you worked in with me>

Put one item per bullet, each on a single line. Write "None" under a heading with nothing in it. Leave out secrets: no API keys, tokens or passwords. Write nothing before or after.`

export type CarryOver = {
  from?: string
  about: string[]
  rules: string[]
  permissions: string[]
  projects: string[]
  missing: string[]
  secrets: number
  unparsed?: string
}

// What Import adds to the global AGENTS.md from an old agent's answer: picked About me and Rules lines, or its whole
// answer (text) when it had no headings. from: the app it came from.
export type CarryOverPick = { from?: string; about: string[]; rules: string[]; text?: string }

/** The block Import appends to the global AGENTS.md for a carry-over (empty when nothing is picked); its ≈tokens show before Import. */
export function carryoverBlock(pick: CarryOverPick) {
  const from = pick.from?.trim() || 'your old agent'
  const list = (heading: string, items: string[]) => (items.length ? [`### ${heading}`, '', ...items.map((item) => `- ${item}`), ''] : [])
  const body = pick.text?.trim() ? [pick.text.trim(), ''] : [...list('About me', pick.about), ...list('Rules', pick.rules)]
  return body.length ? [`## Imported from ${from}`, '', ...body].join('\n') : ''
}

// What Import from your setup did (setup.imported): the spaces it made, by id, and one short line for each thing it
// did and each it left out.
export type SetupImported = { spaces: string[]; done: string[]; skipped: string[] }

// What Import from your setup offers beyond projects, joined across engines: each with the engine ids it came from, or
// the name of an app an extension found it in (Extension.findSetup: "Cursor"). projectServers: the files the projects
// being imported may keep servers in, each with its app, read on Import only if the user ticks it.
export type DetectedSetup = {
  // shown: the server's command line or address as the dialog lists it, any password, key or token in it masked
  // (setup-detect.ts maskedLine), so the window never has to work out what's secret.
  servers: (SetupServer & { engines: string[]; shown?: string })[]
  skills: (SetupSkills & { engines: string[] })[]
  instructions: (SetupInstructions & { engines: string[] })[]
  commands: (SetupImportCommand & { engines: string[] })[]
  projectServers?: { source: string; file: string }[]
  // What each engine leaves behind (UserSetup.left), for one line under the groups.
  left?: (SetupLeft & { engines: string[] })[]
}

// A folder Import projects suggests making a space of: one the engines worked in lately, not already a space.
// git: whether it's a git repo; absent when Kothar didn't look, as macOS asks the user before an app reads a folder in
// Documents, Desktop or Downloads, and a list of suggestions shouldn't set off that prompt. engines: the engine ids that
// worked there. at: the latest time any did.
export type SuggestedFolder = { path: string; name: string; engines: string[]; at: string; git?: boolean }

export type NewChat = { name: string; engine?: string; folders?: string[]; files?: string[] }

// Under the largest attachment (attachmentLimitOf), past these sizes the composer warns that a file, or a message's
// files together, are large: slow to send and costly in context if an agent reads them. Pictures past LARGE_ATTACHMENT_BYTES go to the
// agent by path only, not as image input (turn.ts imagesFor).
export const LARGE_ATTACHMENT_BYTES = 20_000_000
export const LARGE_ATTACHMENTS_TOTAL_BYTES = 75_000_000
// Past this, the composer asks before attaching a file at all (possible only with the limit past it, or none).
export const HUGE_ATTACHMENT_BYTES = 500_000_000
// Files up to this size ride the message itself as base64, while a message's inline files stay under
// INLINE_ATTACHMENTS_TOTAL_BYTES (base64 grows by a third; the WebSocket takes 100 MiB a message). Bigger ones are
// streamed to the core first (POST /uploads, uploads.ts) and the message names them by uploadId.
export const INLINE_ATTACHMENT_BYTES = 10_000_000
export const INLINE_ATTACHMENTS_TOTAL_BYTES = 50_000_000
// The largest file the user lets a message carry (Settings → Work folder → Largest attachment), checked when a file is
// attached, streamed (POST /uploads) and sent. Saved in settings.json as bytes, 0 for no limit; absent, the default.
export const DEFAULT_ATTACHMENT_LIMIT = 200_000_000
export const ATTACHMENT_LIMITS = [25_000_000, 100_000_000, 200_000_000, 500_000_000, 1_000_000_000, 0]
/** The largest attachment allowed, in bytes, or undefined for no limit. */
export const attachmentLimitOf = (settings: { attachmentLimit?: number }) => {
  const bytes = settings.attachmentLimit ?? DEFAULT_ATTACHMENT_LIMIT
  return bytes > 0 ? bytes : undefined
}
/** Why a file is refused for its size, or undefined if it fits under limit (undefined: no limit). */
export const tooBigReason = (name: string, size: number, limit: number | undefined) =>
  limit !== undefined && size > limit
    ? `${name} is ${formatBytes(size)}. The most you can attach is ${formatBytes(limit)}: change it in Settings → General.`
    : undefined

/** A size in bytes as people read it: 512 B, 4.2 KB, 13 MB, 1.5 GB (powers of 1000). */
export function formatBytes(bytes: number) {
  if (bytes < 1000) return `${bytes} B`
  const [value, unit] =
    bytes < 1_000_000 ? [bytes / 1000, 'KB'] : bytes < 1_000_000_000 ? [bytes / 1_000_000, 'MB'] : [bytes / 1_000_000_000, 'GB']
  return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)} ${unit}`
}
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

export type { Attachment } from '@kothar/extension-api'

// One way to word a time, for the UI and the core alike (extensions get it as host.time).
export { agoSentence, agoWords, aheadWords, clockWords, dayWords, fullWords, momentWords, resetWords, spanWords, timeWords } from './time-words.ts'
export type { TimeWords, TimeWordsWhen } from './time-words.ts'

// A file sent with a message: its contents inline (base64), or the id of a file already streamed to the core
// (uploadId, uploads.ts) with its size.
/** Where in a window an extension panel shows: the right or left sidebar's tab, the dock, a popup, or a header button. */
export const PANEL_PLACES = ['right', 'left', 'dock', 'popup', 'header'] as const
export type PanelPlace = (typeof PANEL_PLACES)[number]

export type Upload = { name: string; mimeType: string; base64: string } | { name: string; mimeType: string; uploadId: string; size: number }

// A worker's final reply to its lead: which worker, and why its turn ended early, if it did. from: an extension's
// report of its own background work instead (ExtensionHost.report), by the extension's id, which chatId is then too.
// changes: one line per repo for a worker with its own checkouts that changed something
// (subagent-review-text.ts changesText), so the lead knows there's work to review.
// summary: the same in plain words for the user (changeSummary), one line per repo, shown under the report once its
// review card is gone (its copy removed, its work sent for review).
// task: a subagent's whole task when its name is that task cut short (subagentName), for its report's heading: the
// subagent's chat, the only other place it's kept, goes once it reports. For the user only; agents never see it.
// How many space-to-space messages one chain may hold (space-messages.ts): A asks B (1), A asks again after B's reply
// (2), and once more (3). A reply never counts; it carries the hops of the message it answers.
export const MAX_SPACE_HOPS = 3

// space: a message between two spaces instead (space-messages.ts): chatId and name are the other space's.
// upTo: how many entries the subagent's log held when it reported, so a restart can tell whether it has worked since
// without comparing clock times (a clock set back would make an old report look newer, or a new one older).
export type WorkerReport = { chatId: string; name: string; task?: string; error?: string; from?: string; changes?: string[]; summary?: string[]; space?: SpaceMessage; upTo?: number }

/** Why an extension with community.froze is off, in the notice and on its row ("Off: … Turn it on again to run 1.0.0."). */
export const FROZE_KOTHAR = 'it froze Kothar last time it started'

export const DISK_FULL_WORDS = 'Your disk is full. Free some space, then try again.'
/** Whether an error says a disk is full, as Node, a shell or SQLite puts it. Linux says ENOSPC for file watchers too. */
export const saysDiskFull = (text: string) =>
  /\bENOSPC\b|\bEDQUOT\b|no space left on device|disk quota exceeded|database or disk is full/i.test(text) && !/file watchers/i.test(text)

// The error a turn gets at the next start when Kothar crashed or was killed during it. Kept in logs, so keep it as it is.
export const QUIT_MID_TURN = 'Kothar quit during this turn'

// How a report's error starts when Kothar's quit or crash cut the subagent off. Instructions for its lead follow it, so the window says it in the user's words instead (transcript-items.tsx ReportCard). Reports are saved with
// it: keep this sentence as it is, or older ones show the instructions again.
export const CUT_OFF_BY_RESTART_START = 'Kothar quit or restarted while it worked, so it was cut off.'

// steering: handed to the running turn, waiting for its next tool boundary. takeBack: the engine can still be asked to
// drop it (Session.unsteer), so chat.unqueue takes it back and chat.editQueued can open it. resteer: taken back to edit
// (or being taken back, while steering is still set), so it goes into the same turn again once the edit closes.
export type QueuedMessage = {
  id: string
  text: string
  attachments?: Attachment[]
  report?: WorkerReport
  // An extension's message (ExtensionHost.send), by its id: logged with from, so it isn't taken for the user's words.
  from?: string
  steering?: true
  takeBack?: true
  resteer?: true
  // The composer mode the user sent it with (extension id and toggle id, as composer-toggles.ts's modeKey).
  modes?: string[]
  // Typed by the user (chat.send), so it can be edited while it waits (chat.editQueued). Not a report, an extension's or
  // another space's message, or a subagent's task. typedAt: when, logged with it once it runs.
  byUser?: true
  typedAt?: string
  // The window's id for the send (chat.send's id), logged with it, so the same one sent again is known (sends.ts).
  sent?: string
  // The turn's own input, run again (turn.ts retry): logged as a copy of the message already there (ChatEntry again).
  again?: true
  // A window has it open to edit: the whole queue waits until it's saved or cancelled, even once the turn ends. Saved,
  // so a restart mid-edit doesn't send the old wording either.
  editing?: true
  // Left from when its space was archived (put-away.ts): it waits until the user writes there.
  untilWritten?: true
}

// A chat's latest turn that ended with an error, with nothing run since: end and input are where it ended and the
// message (or worker report) that started it are in the log, resetsAt when the engine said its usage limit lifts.
export type FailedTurn = { end: number; input: number; resetsAt?: string }

const endsTurn = (entry: ChatEntry) => entry.type === 'turn.completed' || entry.type === 'session.ended'

/** The turn chat.retry sends again, if any. entries: the log, or its latest page, which starts at index from. */
export function failedTurn(entries: readonly ChatEntry[], from = 0): FailedTurn | undefined {
  const end = entries.findLastIndex((e) => endsTurn(e) || e.type === 'user.message' || e.type === 'turn.started' || (e.type === 'worker.report' && !e.quiet))
  const ended = entries[end]
  if (!ended || !endsTurn(ended) || !('error' in ended) || !ended.error) return undefined
  let resetsAt: string | undefined
  for (let i = end - 1; i >= 0; i--) {
    const entry = entries[i]!
    if (endsTurn(entry)) return undefined
    if (entry.type === 'limit.reached' && entry.resetsAt) resetsAt ??= entry.resetsAt
    if ((entry.type === 'user.message' && !entry.midTurn) || (entry.type === 'worker.report' && !entry.quiet)) return { end: from + end, input: from + i, ...(resetsAt && { resetsAt }) }
  }
  return undefined
}

// An extension's tab in the right sidebar, and an extension's action under Context's Advanced, for one chat.
// placement, shortcut and launcher as the panel declares them (ExtensionPanel).
export type PanelTab = {
  extension: string
  id: string
  title: string
  // Without one the tab shows the title's first letter.
  icon?: IconRef
  placement?: 'tab' | 'popup' | 'dock' | 'header'
  // A popup that fills the window (ExtensionPanel.size).
  size?: 'full'
  shortcut?: string
  launcher?: boolean
  // A dock kept out of the right sidebar's tabs (ExtensionPanel.tab false).
  tab?: false
  // A tab with nothing in it for this chat yet (ExtensionPanel.empty): out of the tab row unless it's open.
  empty?: true
}
// The extension that shows a chat's file links in one of its popups (ExtensionFileOpener): its label says what a click
// does.
export type FileOpenerInfo = { extension: string; panel: string; label: string }
// One of an extension's live transcript cards (ExtensionNoteView) the chat can draw now.
export type NoteViewInfo = { extension: string; id: string }
export type CommandInfo = { extension: string; id: string; label: string; hint?: string }
// An extension's line under Context's Advanced (Extension.statusLine).
export type StatusLineInfo = { extension: string; text: string; tone?: ExtensionTone; hint?: string }
// An extension's button on the chat's messages (ExtensionMessageAction), and the entries it marks.
export type MessageActionInfo = {
  extension: string
  id: string
  label: string
  activeLabel?: string
  icon: IconRef
  hint?: string
  activeHint?: string
  kinds: ('user' | 'work' | 'talk')[]
  marked: number[]
}
// An extension's folded row under the chat's messages (ExtensionMessageDetail), and the entries that get it (all of its
// kinds when absent).
export type MessageDetailInfo = {
  extension: string
  id: string
  label: string
  hint?: string
  kinds: ('user' | 'work' | 'talk')[]
  entries?: number[]
}
// An extension's switch in the chat's composer (ExtensionComposerToggle), and whether it's on in the chat.
export type ComposerToggleInfo = {
  extension: string
  id: string
  label: string
  on: boolean
  icon?: IconRef
  hint?: string
  activeHint?: string
}

/**
 * What a finished turn was about, for the Inbox (core last-turn.ts), each text cut between words. asked: the user's last
 * words, or with askedBy, those of the space of that name, which asked for it. answer: the start of the final reply, as
 * Markdown. stopped: the turn was stopped. error: why it failed.
 */
export type LastTurn = { asked?: string; askedBy?: string; answer?: string; stopped?: true; error?: string }

// A chat's info as the UI gets it, with what the core alone works out and never saves. run: what it runs now. lastTurn:
// only for a space the user hasn't seen since its turn ended (isUnread), so its history needn't be loaded.
// wroteAt: only for a space: when the user last wrote to it, else when it was made (wrote-at.ts).
export type ShownChatInfo = ChatInfo & { run?: Run; lastTurn?: LastTurn; wroteAt?: string }

export type ChatState = ShownChatInfo & {
  status: ChatStatus
  // A message sent with steer now goes into the running turn; otherwise it waits for the turn to end.
  steers?: true
  entries: ChatEntry[]
  // Where entries starts in the chat's log: the UI gets the latest page, and asks for older ones (chat.history).
  // Absent: from the start.
  from?: number
  draft: string
  queue: QueuedMessage[]
  // What extensions are waiting on the user for, while the turn runs (ExtensionHost.wait).
  waits?: ChatWait[]
  // The usage its engines reported (usage.jsonl), its own only; the UI adds up a space's. Absent: none reported.
  usage?: UsageTotals
  // What its workers that have since been removed used (carried up to it). Absent: none.
  workersUsage?: UsageTotals
  // What a window took back or undid and hasn't said it has, by id (chat.handedBack). Absent: none.
  handedBack?: string[]
  // A subagent only: whether Kothar closing or crashing cut it off, with nothing run in it since. Its log can't say: a
  // quit ends its turn as "Interrupted", as the user's Stop does. Absent from an older core.
  cutOff?: boolean
}

export type ChatWait = ExtensionWait & { extension: string }

export type ClientMessage =
  // This window's navigator.onLine, sent as it connects and on each online/offline event (connectivity.ts).
  | { type: 'connectivity.report'; online: boolean }
  | { type: 'engine.setEnabled'; engine: string; enabled: boolean }
  // Runs every adapter's detect again (Check again, on the setup screen and in Settings → Engines); each engine's new status comes as engine.updated.
  | { type: 'engines.detect' }
  // Adds an ACP agent (no id) or edits one (its id); the core answers with engines.updated.
  | { type: 'acpAgent.save'; agent: Omit<AcpAgent, 'id'> & { id?: string } }
  | { type: 'acpAgent.remove'; engine: string }
  // request: why it couldn't be made comes back with this number (error's request), for the dialog that asked to show.
  | ({ type: 'chat.create'; request?: number } & NewChat)
  // Import projects: the folders the engines worked in lately that aren't spaces yet (answered with projects.suggested).
  | { type: 'projects.suggest' }
  // Import from your setup: make a space of each folder, hand the servers and skill folders to the extensions that take
  // them, and link the instruction files for every chat (answered with setup.imported).
  // commands: slash commands to copy as skills; projectCommands: also those in each imported folder's .claude/commands.
  | {
      type: 'setup.import'
      folders: string[]
      servers: SetupServer[]
      skills: string[]
      instructions: string[]
      commands?: SetupImportCommand[]
      projectCommands?: boolean
      // Also the servers each imported folder keeps for an app (DetectedSetup.projectServers), read on Import.
      projectServers?: boolean
      // What the user picked from their old agent's answer, appended to the global AGENTS.md. Never permissions.
      carryover?: CarryOverPick
    }
  // Bring what your old agent knows: read its pasted answer (answered with carryover.parsed). Nothing leaves the machine.
  | { type: 'carryover.parse'; text: string }
  // Unlink another app's instruction file that Import linked for every chat.
  | { type: 'instructions.unlink'; path: string }
  // Settings → Tools and context: what a chat's sessions get, with ≈tokens (answered with toolCost); none: the newest space.
  | { type: 'toolCost.get'; chatId?: string }
  | { type: 'chat.rename'; chatId: string; name: string }
  // Try a damaged space's files again (DamagedSpace), after the user fixed or restored them.
  | { type: 'chat.reopen'; chatId: string }
  // Bring a space up in every open window (kothar space in a terminal); the core answers with chat.show to all.
  | { type: 'chat.show'; chatId: string }
  // Pins a space at `index` among the pinned ones, or unpins it (no index: its date then says where it goes).
  | { type: 'chat.move'; chatId: string; pinned: boolean; index?: number }
  | { type: 'chat.delete'; chatId: string }
  // The user has seen the chat's latest turn.
  | { type: 'chat.read'; chatId: string }
  // The page of the chat's log before entry `before`, reaching back to entry `to` if given; or with `after` instead,
  // the page from entry `after` on (from the start of its turn), for a view that holds only part of a long chat.
  | { type: 'chat.history'; chatId: string; before: number; to?: number }
  | { type: 'chat.history'; chatId: string; after: number }
  // A model of the chat's own (on `engine`, else its current one), or none to follow its model list again; and a
  // thinking level of its own, or none to take the list's.
  | { type: 'chat.setModel'; chatId: string; engine?: string; model?: string; thinking?: ThinkingLevel }
  | { type: 'chat.setPermission'; chatId: string; name: PermissionSwitch; enabled?: boolean }
  // The chat's own allowed SSH hosts, or none to take its space's or Settings' again.
  | { type: 'chat.setSshHosts'; chatId: string; hosts?: SshHost[] }
  // Puts a chat on a permission profile (built in or the user's): its switches and SSH hosts become the chat's own.
  | { type: 'chat.setProfile'; chatId: string; profile: string }
  | { type: 'chat.dismissProfileNotice'; chatId: string }
  // A worker's changes waiting on its space (ChatInfo.workerBranches): chatId is the space, workerId the worker's.
  // done: it sent its work for review on a branch of its own; its copy goes (worker-checkouts.ts done).
  | { type: 'worker.review'; chatId: string; workerId: string; action: 'merge' | 'squash' | 'discard' | 'keep' | 'done' }
  // A space's setup script for its workers' own worktrees; empty or absent: none.
  | { type: 'chat.setSetupScript'; chatId: string; script?: string }
  // steer: hand it to the running turn if its engine can steer; otherwise, or without it, it waits for the turn to end.
  // draft: the composer's own message. If the core refuses it, the sender hears chat.refused with the message back,
  // instead of a thrown error, so nothing typed is lost.
  // modes: the composer modes picked when it was sent, as QueuedMessage.modes, [] for none: for a message the window held
  // while offline, which arrives late. Without it, the modes picked as it arrives go with it.
  // id: made by the window, which keeps the message until the core answers chat.accepted (it's queued or logged) or
  // chat.refused with it. The same id sent again, after a dropped connection, is answered again and never runs twice.
  | { type: 'chat.send'; chatId: string; text: string; attachments?: Upload[]; steer?: boolean; draft?: boolean; modes?: string[]; id?: string }
  // The user's own message (QueuedMessage.byUser) comes back as chat.takenBack; anything else is only removed. confirms:
  // the window will say it has it (chat.handedBack). An older one doesn't, and its files wait 30 days (hand-backs.ts).
  | { type: 'chat.unqueue'; chatId: string; id: string; confirms?: boolean }
  // About what came with `kept` (chat.takenBack, chat.undone). saved: this window has it, so the core's copies may go.
  // Otherwise the answer never came (the connection dropped), and ChatState.handedBack still names it: give it again.
  | { type: 'chat.handedBack'; chatId: string; id: string; saved: boolean }
  // The user's queued message (QueuedMessage.byUser), edited where it waits. text: saved in place, keeping its files,
  // modes and place, and the queue lets go; the sender hears chat.queueEdited. Without it, hold: the edit opens (the
  // queue waits) or is cancelled. A steered one is asked back from the engine first (QueuedMessage.resteer).
  | { type: 'chat.editQueued'; chatId: string; id: string; text?: string; hold?: boolean }
  // Deletes the message at entry in the chat's log: the user's, a worker's report, or the agent's reply with the tool
  // calls and thinking around it. Not while its turn runs.
  | { type: 'chat.deleteMessage'; chatId: string; entry: number }
  // The user's message at entry, edited: it and everything after it are removed, and text runs as a new turn with the
  // message's attachments. Only on a stopped chat.
  | { type: 'chat.editMessage'; chatId: string; entry: number; text: string }
  // Removes the user's message at entry and everything after it; replies with chat.undone, for the composer. undo: an id
  // the window made up for it, to say it has it by (chat.handedBack); an older window sends none.
  | { type: 'chat.undoMessage'; chatId: string; entry: number; undo?: string }
  | { type: 'chat.interrupt'; chatId: string; force?: boolean }
  // Sends the failed turn that ended at entry again (failedTurn), while the chat is idle with nothing queued; otherwise,
  // or once anything has run since, it does nothing, so a second click never sends it twice.
  | { type: 'chat.retry'; chatId: string; entry: number }
  // trustHost: also add the SSH server the card offered (the entry's sshHost) to the space's Allowed SSH hosts, or
  // Settings' (global). Only with allow.
  // always: also let the chat message the space the card named (the entry's alwaysMessage) without asking. Only with allow.
  | { type: 'permission.respond'; chatId: string; requestId: string; allow: boolean; trustHost?: 'space' | 'global'; always?: true }
  // Takes an Always allow back: the user is asked again before the chat messages the space `to`.
  | { type: 'chat.askBeforeMessaging'; chatId: string; to: string }
  | { type: 'question.respond'; chatId: string; requestId: string; answers?: Answers }
  // Replies with chat.context and chat.extensions.
  | { type: 'context.get'; chatId: string }
  // opened: the user just opened it from its launcher or keys (ExtensionPanel.onOpen). place: where in the window it
  // shows (PanelPlace), as one panel can show in two at once: a dock panel is a sidebar tab too.
  | { type: 'extension.panel.get'; chatId: string; extension: string; panel: string; opened?: true; place?: PanelPlace }
  // The window stopped showing a panel it asked for (closed it, moved to another chat or tab) in that place:
  // once no window shows it anywhere, it's no longer drawn again when its extension asks (host.refresh).
  | { type: 'extension.panel.close'; chatId: string; extension: string; panel: string; place?: PanelPlace }
  | { type: 'extension.panel.action'; chatId: string; extension: string; panel: string; action: ExtensionAction }
  | { type: 'extension.space.set'; chatId: string; extension: string; key: string; value: string | number | boolean }
  | { type: 'extension.command'; chatId: string; extension: string; command: string }
  // One of an extension's message actions, on the message at entry in the chat's log.
  | { type: 'extension.message.action'; chatId: string; extension: string; action: string; entry: number }
  // The name the user typed in a message action's field (ExtensionMessageAction.naming), for the message at entry.
  | { type: 'extension.message.name'; chatId: string; extension: string; action: string; entry: number; text: string }
  // Draws one of an extension's message details for the message at entry; replies with extension.detail.
  | { type: 'extension.detail.get'; chatId: string; extension: string; detail: string; entry: number }
  // A tool call's page (ToolFrameRef.id), and a request its page made (the MCP Apps tools/call or resources/read), each
  // answered to its sender with toolFrame or toolFrame.reply. approved: the user allowed it under the page.
  | { type: 'toolFrame.get'; chatId: string; frame: string }
  | { type: 'toolFrame.request'; chatId: string; frame: string; requestId: string; method: string; params?: unknown; approved?: boolean }
  | { type: 'extension.noteView.get'; chatId: string; extension: string; noteView: string; key: string }
  | { type: 'extension.noteView.action'; chatId: string; extension: string; noteView: string; key: string; action: ExtensionAction }
  // One of an extension's composer toggles, turned on or off in the chat. also: on beside the mode that's on, not in its
  // place, for a message handed back that ran in more than one.
  | { type: 'extension.toggle'; chatId: string; extension: string; toggle: string; on: boolean; also?: true }
  | { type: 'extension.wait.answer'; chatId: string; extension: string; button: string }
  // requestId: answered with context.reply.
  | { type: 'context.add'; chatId: string; section: 'folders' | 'files'; path: string; requestId?: string; restore?: ContextRestore }
  | { type: 'context.remove'; chatId: string; section: 'folders' | 'files'; path: string }
  | { type: 'context.folderMode'; chatId: string; path: string; mode: FolderMode }
  // A git folder's Where agents edit for this chat and its subagents; mode absent goes back to the inherited one.
  | { type: 'context.gitMode'; chatId: string; path: string; mode?: GitMode }
  // A folder set to Work on a copy: what changed in its copy (replies context.copyChanges), and copying the picked
  // files back into the folder (replies context.copyChanges again, or with error). overwrite: the user confirmed
  // overwriting originals that changed since the copy was made.
  | { type: 'context.copyChanges'; chatId: string; path: string }
  | { type: 'context.copyBack'; chatId: string; path: string; files: string[]; overwrite?: boolean }
  // The global AGENTS.md (Settings → Agents → About you). requestId: answered with context.reply once written. base: the
  // text the edit began from; refused if the file differs.
  | { type: 'instructions.write'; text: string; requestId?: string; base?: string }
  | { type: 'workFolder.set'; path: string }
  | { type: 'permission.setDefault'; name: PermissionSwitch; enabled: boolean }
  | { type: 'permission.setSshHosts'; hosts: SshHost[] }
  // The user's own profiles, the whole list: chats on a changed one take its new values, chats on a deleted one go to
  // Always ask with a notice. setDefault: the profile new spaces start on; absent, they follow the switches as before.
  | { type: 'profiles.set'; profiles: PermissionProfile[] }
  | { type: 'profiles.setDefault'; profile?: string }
  // asks: for a community extension turned on after the question (turnOnQuestion), what that said it asks for; refused if
  // its files ask for more by now.
  | { type: 'extension.setEnabled'; extensionId: string; enabled: boolean; asks?: Asks }
  | { type: 'extension.setValue'; extensionId: string; key: string; value: string | number | boolean }
  // Saves the user's edit of one of an extension's prompts; without text (or with the default), back to the default.
  | { type: 'extension.prompt.set'; extensionId: string; promptId: string; text?: string }
  // Settings → Agents › Subagents. text undefined: the instructions go back to their default.
  | { type: 'workers.set'; start?: boolean; limit?: number; ownCheckouts?: boolean; pickModels?: boolean }
  // Settings → Engines → Tools: a master switch (every engine's without engine), one tool (on absent: back to its
  // default), or every tool of an engine back to its default.
  | { type: 'engineTools.setEnabled'; engine?: string; enabled: boolean }
  | { type: 'engineTools.setTool'; engine: string; tool: string; on?: boolean }
  | { type: 'engineTools.reset'; engine: string }
  | { type: 'workers.prompt.set'; text?: string }
  // Settings → Prompts: one of Kothar's own prompts (core-prompts.ts). text undefined: back to its default.
  | { type: 'corePrompt.set'; id: string; text?: string }
  | { type: 'extension.install'; extensionId: string }
  | { type: 'extension.cancelInstall'; extensionId: string }
  // An extension's extra download (ExtensionInfo.setupNotice): Not now, and that the Inbox showed its card.
  | { type: 'extension.setup.notNow'; extensionId: string }
  | { type: 'extension.setup.seen'; extensionId: string }
  // The user's answer to an extension's one-off upgrade (ExtensionInfo.upgrade), answered with extension.updated.
  | { type: 'extension.upgrade'; extensionId: string; action: UpgradeAction }
  // Draws the extension's settings view again (the page opened), answered with extension.updated.
  | { type: 'extension.settingsView.get'; extensionId: string }
  // Sent only by windows of Kothar 0.6.1 and older, on leaving the page; accepted and ignored.
  | { type: 'extension.settingsView.close'; extensionId: string }
  | { type: 'extension.settingsView.action'; extensionId: string; action: ExtensionAction }
  // Whether this window holds text typed into the extension's views that it hasn't sent (unsent-text.ts): on each change,
  // and again as it reconnects.
  | { type: 'extension.unsent'; extensionId: string; unsent: boolean }
  // The pane of one row in an extension's Marketplace tab (Extension.marketplace), answered with extension.marketView;
  // an action on it is answered the same way, and with extension.updated for the tab's rows.
  | { type: 'extension.market.view'; extensionId: string; item: string }
  | { type: 'extension.market.action'; extensionId: string; item: string; action: ExtensionAction }
  | { type: 'extension.market.uninstall'; extensionId: string; item: string }
  // The master switch for community extensions (off by default): while it's off, none loads, whatever its own switch
  // says.
  | { type: 'communityExtensions.setEnabled'; enabled: boolean }
  // The Marketplace's switch (on unless the user turned it off): while it's off, it can't be browsed or installed from.
  | { type: 'marketplace.setEnabled'; enabled: boolean }
  // Stops every chat as quitting does, then starts Kothar again, so community extension changes apply.
  | { type: 'app.restart' }
  | { type: 'models.setList'; role: ModelRole; models: ModelRow[] }
  | { type: 'memory.set'; engine?: string; model?: string }
  // away, here and in signInAgain: asked from a paired device, so no one is at this computer's browser. The core's server
  // sets it (server.ts); a window needn't.
  | { type: 'account.login'; engine: string; provider?: string; method?: string; away?: true }
  | { type: 'account.code'; engine: string; code: string }
  | { type: 'account.addApiKey'; engine: string; key: string; provider?: string; method?: string }
  | { type: 'account.cancelLogin'; engine: string }
  // Reruns the engine's sign-in into the same account's folder: same id and usage history.
  | { type: 'account.signInAgain'; engine: string; accountId: string; away?: true }
  | { type: 'account.use'; engine: string; accountId: string }
  | { type: 'account.remove'; engine: string; accountId: string }
  // Reads the models of the local server at url now and, if agents can run any, saves it for the engine. apiKey: for a
  // server that wants one; without it, the one saved with the same url is used.
  | { type: 'localModels.save'; engine: string; url: string; apiKey?: string }
  | { type: 'localModels.remove'; engine: string }
  // Replies with marketplace.catalog. saved: what the last check found, read from disk with nothing asked of the network;
  // no reply when there's none.
  | { type: 'marketplace.list'; saved?: true }
  // Installs the catalog entry from its repo's latest release, or updates it, then sends everyone market.installed (and
  // themes.updated for a theme); replies market.installFailed if it can't. turnOn (an extension not yet installed, once
  // the user confirmed): turns it on too, and community extensions, as market.installSuggested does; asks is what the
  // question said it asks for, and it's refused if the release asks for more or it's installed by now. confirmed (an update
  // of one that's on): what the user was shown and said yes to; it stays on only if that's what arrives (coversUpdate).
  | { type: 'market.install'; kind: MarketKind; id: string; turnOn?: true; asks?: Asks; confirmed?: ConfirmedUpdate }
  | { type: 'market.uninstall'; kind: MarketKind; id: string }
  // Reads a folder on this computer (an extension or themes) and replies market.localChecked with what installLocal
  // would install, writing nothing, so the user confirms it first like any Marketplace item.
  | { type: 'market.checkLocal'; path: string }
  // Copies a folder on this computer (an extension or themes) as a local install; replies market.localInstalled or
  // market.localFailed.
  | { type: 'market.installLocal'; path: string }
  // Searches the message text of every space (and chat an extension owns), not workers. Replies search.results
  // with the same id, so a reply to an older query can be told apart.
  | { type: 'search'; id: number; query: string }
  // Find in this chat (⌘F): every message of one chat (a subagent's too) whose text holds the query, its whole log,
  // loaded in the view or not. Replies find.results with the same id.
  | { type: 'find'; id: number; chatId: string; query: string }
  // A file's diff on a turn's changes line: diff is its index among the turn's kept copies (key). Replies
  // changes.diffed with the same id.
  | { type: 'changes.diff'; id: number; chatId: string; key: string; diff: number; name: string }
  // Opens the user's terminal app at one of the chat's folders: a context folder, its space's work folder or a
  // checkout. Replies terminal.result.
  | { type: 'terminal.open'; chatId: string; path: string }
  // 'auto' for the system's default terminal, or one of WorkFolder.terminals by id.
  | { type: 'terminal.set'; terminal: string }
  | { type: 'gitMode.set'; mode: GitMode }
  | { type: 'gitMode.dismissNotice' }
  // Not now on the notice that an extension is now in the Marketplace (WorkFolder.movedOut): gone for good.
  | { type: 'movedOut.dismiss'; id: string }
  // Install on that notice, once the user confirmed: installs it from the Marketplace and turns it on (and community
  // extensions). asks: as market.install's. Replies market.installFailed if it can't.
  | { type: 'movedOut.install'; id: string; asks: Asks }
  // A switch in Home's first welcome (SUGGESTED_EXTENSIONS), once the user confirmed: installs it from the Marketplace
  // and turns it on (and community extensions), as movedOut.install does. Replies market.installFailed if it can't.
  | { type: 'market.installSuggested'; id: string; asks: Asks }
  // Show in Finder, for an extension view's text with reveal: only inside Kothar's own folders (host.reveal's rule).
  | { type: 'reveal'; path: string }
  // Which of the paths a chat's messages mention exist in its folders, checkouts, work folder or garage folder, as
  // written (relative or absolute, without :line). Replies files.checked.
  | { type: 'files.check'; chatId: string; paths: string[] }
  // Opens a path files.checked found: with the editor in settings (at line and col where it can), with the system's
  // default app ('app', for a picture), or a terminal at its folder. Errors come back as an error toast.
  // 'viewer': the chat's file opener (FileOpenerInfo) shows it, replying file.shown; if it doesn't, the editor opens it.
  // 'finder': shows it in Finder, inside the chat's places or outside them. outside: the user said yes to opening a file
  // outside the chat's places (files.checked's outside); without it those are refused.
  | { type: 'file.open'; chatId: string; path: string; line?: number; col?: number; in?: 'editor' | 'app' | 'terminal' | 'viewer' | 'finder'; outside?: true }
  // 'system' for the system's default app, 'custom' for command, or one of WorkFolder.editors by id.
  | { type: 'editor.set'; editor: string; command?: string }
  // Settings → General → Open files with. row: 'pdf', 'image', 'other' or an added type ('.md'); app: an .app's path or
  // 'system' for the default app. choose: Other app…, macOS's own app chooser, then set. add: a row for one file type,
  // on the default app; rename keeps its app; remove drops it.
  | { type: 'openWith.set'; row: string; app: string }
  | { type: 'openWith.choose'; row: string }
  | { type: 'openWith.add'; ext: string }
  | { type: 'openWith.rename'; from: string; to: string }
  | { type: 'openWith.remove'; ext: string }
  // Settings → Work folder → Largest attachment: bytes, 0 for no limit.
  | { type: 'attachmentLimit.set'; bytes: number }
  // Settings → Appearance → Show token counts.
  | { type: 'tokens.show'; shown: boolean }
  | { type: 'debugMode.set'; on: boolean }
  // Debug mode's scroll recorder: a batch of JSON lines about what moved a chat's view (chats/<id>/scroll-debug.jsonl).
  | { type: 'debug.scroll'; chatId: string; lines: string[] }
  | { type: 'spacesSeeEachOther.set'; on: boolean }
  // First-run setup: gone through to the end, or what the user did with community extensions there.
  | { type: 'setup.note'; what: SetupNote }

// One message matching a search. snippet is one line around the match, which sits at match.start; nth counts the
// earlier messages in the same chat that match too.
export type SearchHit = {
  chatId: string
  at: string
  // card: an extension's live card in the transcript (a plan's). It isn't a message, so nth doesn't count it.
  kind: 'user' | 'text' | 'report' | 'card'
  snippet: string
  match: { start: number; length: number }
  nth: number
  // Where the message is in the chat's log.
  entry: number
}

// One message of a chat matching Find in this chat: where it is in the chat's log, and how many times the query
// shows in its text as the transcript draws it (Markdown's marks left out).
export type FindHit = { entry: number; count: number }

export const BAD_TOKEN_CLOSE_CODE = 4401
// A phone's half of its credential that the page keeps (request-access.ts): in this header on uploads and GET /device, and on
// the socket as the subprotocol after DEVICE_PROTOCOL. Never in a URL.
export const DEVICE_KEY_HEADER = 'x-kothar-device'
export const DEVICE_PROTOCOL = 'kothar-device'

// Remote access (remote-access.ts): another computer reaching this core with a device token. Kept apart from
// CoreMessage and ClientMessage: today's window and CLI never see them. The window's reducer has no case for an unknown
// message type (it would throw), and the CLI takes only a snapshot as its first message, so hello goes to device
// sockets only, and access.* replies only to the socket that asked.

/** The first frame a device socket gets, before the snapshot. */
export type HelloMessage = { type: 'hello'; app: string; protocol: number; min: number }
/** GET /.well-known/kothar: that a Kothar core answers here, and which. No secrets. */
export type KotharDescriptor = { app: string; protocol: number; min: number; name: string; pairing: 'code' }
/** POST /pair's 400/429/503 body: `{ error }`. */
export type PairError = 'expired' | 'used' | 'bad-code' | 'slow-down' | 'unavailable'
/** A paired computer as lists show it; never its token or hash. */
export type DeviceInfo = { id: string; name: string; createdAt: number; lastSeenAt: number | null }
/** The longest name a paired device keeps. */
export const DEVICE_NAME_MAX = 100

export type AccessRequest =
  // A one-time pairing code (10 minutes) to type on another computer.
  | { type: 'access.pairing.create' }
  // A device token straight away, as pairing over SSH does.
  | { type: 'access.device.issue'; name: string }
  | { type: 'access.devices.list' }
  // Signs a device out; its sockets close with BAD_TOKEN_CLOSE_CODE.
  | { type: 'access.device.revoke'; deviceId: string }
  // Renames a device in the lists; it stays signed in. An empty name keeps the old one. The window and the CLI only.
  | { type: 'access.device.rename'; deviceId: string; name: string }
  // Allows (or with allowed: false, stops allowing) an exact https Origin devices may come from, such as Tailscale Serve's.
  | { type: 'access.origin.set'; origin: string; allowed?: boolean }
  // Phone access (phone-access.ts): whether phones may open Kothar here over Tailscale, and turning it on or off. The
  // window and the CLI only; answered with access.phone.
  | { type: 'access.phone.status' }
  | { type: 'access.phone.set'; on: boolean }
  // What's saved about sharing on Tailscale, and a change to it (share-state.ts), for the CLI, which runs tailscale
  // itself. The window and the CLI only; answered with access.sharing.
  | { type: 'access.sharing.get' }
  | { type: 'access.sharing.set'; since: string; change: ShareChange }
  // A phone page in front asks now and then whether its socket still reaches the core (ui connection.ts); any socket
  // may ask. Answered at once with access.pong, to that socket only.
  | { type: 'access.ping' }

export type AccessReply =
  | { type: 'access.pong' }
  | { type: 'access.pairing'; code: string; expiresAt: number }
  | { type: 'access.device.issued'; token: string; deviceId: string }
  // warning: a sign-out that couldn't be saved yet (a full disk), in words to show the user as they are.
  // renamed: the device whose rename this answers, so the window that asked can tell it from any other list.
  | { type: 'access.devices'; devices: DeviceInfo[]; publicOrigins: string[]; warning?: string; renamed?: string }
  // deviceId: the device a refused rename was for.
  | { type: 'access.error'; request: string; message: string; deviceId?: string }
  // on: phones may come in, at url. problem: why it couldn't be turned on, or what's wrong now, with the next step.
  | { type: 'access.phone'; on: boolean; url?: string; problem?: PhoneProblem; warnings?: string[]; devices: DeviceInfo[] }
  // changed: false when the state named in `since` was no longer the current one, so nothing was saved.
  | { type: 'access.sharing'; changed: boolean; state: SharingState }

/**
 * What the core has saved about sharing on Tailscale: the core ports it was shared with, the addresses devices may come
 * from, and why devices.json can't be read, if so. `revision` names this state, for a change made from it.
 */
export type SharingState = { revision: string; corePort: number; corePorts: number[]; origins: string[]; damaged?: string }
/**
 * Sharing went up at an address (allow it, and save the core port), or came down (forget every address but those
 * still live; entriesGone: and the saved port, since no entry of Kothar's is left).
 */
export type ShareChange = { allow: string } | { forgetExcept: string[]; entriesGone: boolean }

/** What stands in the way of phone access, in Kothar's own words: a page to open or a command to run, never Tailscale's output. */
export type PhoneProblem = { kind: string; message: string; link?: string; command?: string }

// The files of a message that goes back in the message box (take-back.ts). missing: ones that were gone. unread: ones that
// couldn't be read or staged just now, which stay where they are. kept: the core keeps the message until it hears, by this
// id, that the window has it saved (chat.handedBack).
export type FilesBack = { kept?: string; attachments: Upload[]; missing?: string[]; unread?: { name: string; path: string }[] }

export type CoreMessage =
  | {
      type: 'snapshot'
      engines: EngineInfo[]
      chats: ChatState[]
      accounts: EngineAccounts[]
      extensions: ExtensionInfo[]
      modelLists: ModelLists
      // Absent from an older core.
      // The global AGENTS.md, edited in Settings → Agents → About you (kept current by context.file). Absent from an
      // older core, and while it can't be read (its context item then says unreadable).
      instructions?: { path: string; text: string }
      memory: MemorySettings
      workers: WorkersSettings
      // Absent from an older core.
      engineTools?: EngineToolsSettings
      corePrompts: PromptInfo[]
      workFolder: WorkFolder
      themes: ThemeFile[]
      installed: InstalledItem[]
      communityExtensions: boolean
      // The Marketplace's switch; absent from an older core, which has none (on).
      marketplace?: boolean
      restart: RestartState
      // Whether Kothar can reach the internet (connectivity.ts); absent from an older core (online).
      connectivity?: Connectivity
      // Spaces whose files couldn't be read at start, shown in the sidebar as "Couldn't open"; absent from an older core.
      damaged?: DamagedSpace[]
      // Chats that can't be saved now, in words (the unsaved message); absent when every one is, and from an older core.
      unsaved?: string
      // This core answers a chat.send's id and knows it again; absent from an older core, which does neither.
      accepts?: true
    }
  // The damaged spaces changed: one opened again (chat.reopen).
  | { type: 'spaces.damaged'; spaces: DamagedSpace[] }
  // Chats can't be saved now (a full disk, no permission), in words to keep on screen; without them, every one is saved.
  | { type: 'unsaved'; message?: string }
  // Kothar went offline or came back (connectivity.ts).
  | { type: 'connectivity'; connectivity: Connectivity }
  | { type: 'engine.updated'; engine: EngineInfo }
  // The whole engine list, after an ACP agent was added or removed.
  | { type: 'engines.updated'; engines: EngineInfo[] }
  | { type: 'accounts.updated'; accounts: EngineAccounts }
  // A /usage the user typed in the chat is being checked (checking), or is done and logged (usage.report).
  | { type: 'chat.usageCheck'; chatId: string; checking: boolean }
  | { type: 'chat.added'; chat: ChatState }
  | { type: 'chat.updated'; chat: ShownChatInfo }
  // away: it wasn't deleted, only left out while its extension is off (chat.added brings it back), so a window keeps
  // what's unsent for it.
  | { type: 'chat.removed'; chatId: string; away?: true }
  // A window opens this chat and comes to the front (asked for with chat.show, as kothar space does).
  | { type: 'chat.show'; chatId: string }
  | { type: 'chat.entry'; chatId: string; entry: ChatEntry }
  // The answer to chat.history: the log's entries from `from` up to `before`; `after` as asked, for a page asked by it.
  | { type: 'chat.history'; chatId: string; before: number; from: number; entries: ChatEntry[]; after?: number }
  | { type: 'projects.suggested'; folders: SuggestedFolder[]; setup?: DetectedSetup }
  | ({ type: 'setup.imported' } & SetupImported)
  | { type: 'carryover.parsed'; carryover: CarryOver }
  // for: the chat asked about, if one was (none: the latest space).
  | { type: 'toolCost'; cost: ToolCost; for?: string }
  // The chat's log changed in place (messages deleted): the latest page, to show instead of what the UI had.
  | { type: 'chat.log'; chatId: string; from: number; entries: ChatEntry[] }
  // The answer to chat.undoMessage, to its sender: what the message said and carried, to put back in the composer,
  // and the modes it was sent in (QueuedMessage.modes), to turn on again.
  | ({ type: 'chat.undone'; chatId: string; text: string; modes?: string[] } & FilesBack)
  // The answer to a chat.send with draft the core refused, to its sender: why, and the message to put back in the composer.
  // modes: those the send came with, to turn on again. id: the send's, if it had one.
  | { type: 'chat.refused'; chatId: string; text: string; attachments: Upload[]; error: string; detail?: string; modes?: string[]; id?: string }
  // The answer to a chat.send with an id, to its sender: the core has it (queued or logged), or had it already.
  | { type: 'chat.accepted'; chatId: string; id: string }
  | { type: 'chat.delta'; chatId: string; text: string }
  | { type: 'chat.thinking'; chatId: string; text: string }
  // steers: see ChatState. Sent again when the turn's session opens or closes.
  | { type: 'chat.status'; chatId: string; status: ChatStatus; steers?: true }
  | { type: 'chat.queue'; chatId: string; queue: QueuedMessage[] }
  // The answer to chat.unqueue for the user's own message, to its sender, sent just before the chat.queue without it: what
  // it said and carried, to put back in the message box. No answer: it was sent first.
  | ({ type: 'chat.takenBack'; chatId: string; id: string; text: string } & FilesBack)
  // How a saved chat.editQueued went, to the window that sent it. error: it couldn't land (sent or removed meanwhile, from
  // another window or the phone); the window keeps the typed text and says so.
  | { type: 'chat.queueEdited'; chatId: string; id: string; error?: string }
  // The chat's usage totals changed: a turn or a one-shot call it asked for reported usage, or (workers) a worker of its
  // was removed and its usage carried up to it.
  | { type: 'chat.usage'; chatId: string; usage: UsageTotals; workers?: UsageTotals }
  | { type: 'chat.waits'; chatId: string; waits: ChatWait[] }
  | { type: 'chat.context'; chatId: string; items: ContextItem[] }
  | {
      type: 'chat.extensions'
      chatId: string
      panels: PanelTab[]
      commands: CommandInfo[]
      // Absent: none.
      statusLines?: StatusLineInfo[]
      // Absent: none.
      messageActions?: MessageActionInfo[]
      // Absent: none.
      messageDetails?: MessageDetailInfo[]
      // Absent: none.
      toggles?: ComposerToggleInfo[]
      // Absent: none.
      noteViews?: NoteViewInfo[]
      // Absent: links open in the editor.
      fileOpener?: FileOpenerInfo
    }
  | { type: 'extension.panel'; chatId: string; extension: string; panel: string; view?: ExtensionView; error?: string }
  | { type: 'extension.detail'; chatId: string; extension: string; detail: string; entry: number; view?: ExtensionView; error?: string }
  // A message action just marked a message and offers to name it (ExtensionMessageAction.naming): the asking window
  // opens a field beside the button. label: the field's name for screen readers; placeholder: what shows without a name.
  | { type: 'extension.message.naming'; chatId: string; extension: string; action: string; entry: number; label: string; placeholder: string }
  | { type: 'toolFrame'; chatId: string; frame: string; page?: ToolFramePage; error?: string }
  // ask: the request needs the user's leave first (ToolFrameReply).
  | { type: 'toolFrame.reply'; requestId: string; result?: unknown; ask?: string; error?: string }
  // waiting: the card waits for the user (ExtensionNoteView.waiting), so it's drawn as an approval is.
  | { type: 'extension.noteView'; chatId: string; extension: string; noteView: string; key: string; view?: ExtensionView; waiting?: true; error?: string }
  | { type: 'context.file'; path: string; text: string }
  // The answer to a context change that carried a requestId, to its sender only.
  // current: what the file says now, when a write was refused because it changed.
  | { type: 'context.reply'; requestId: string; error?: string; current?: string }
  // An extension that's new to the list (a community extension just installed) is added.
  | { type: 'extension.updated'; extension: ExtensionInfo }
  | { type: 'extension.removed'; extensionId: string }
  | { type: 'communityExtensions.updated'; enabled: boolean }
  | { type: 'marketplace.updated'; enabled: boolean }
  | { type: 'restart.updated'; restart: RestartState }
  | { type: 'models.updated'; lists: ModelLists }
  | { type: 'memory.updated'; memory: MemorySettings }
  | { type: 'workers.updated'; workers: WorkersSettings }
  | { type: 'engineTools.updated'; engineTools: EngineToolsSettings }
  | { type: 'corePrompts.updated'; prompts: PromptInfo[] }
  | { type: 'workFolder.updated'; workFolder: WorkFolder }
  // The marketplace's entries, or why they couldn't be fetched (offline, say).
  // checkedAt: when every release was last looked up, in ms; saved: read from disk, as marketplace.list's saved asks.
  | { type: 'marketplace.catalog'; entries?: MarketEntry[]; error?: string; checkedAt?: number; saved?: true }
  // Every installed theme.
  | { type: 'themes.updated'; themes: ThemeFile[] }
  // Everything installed from the marketplace or a folder, and where each came from.
  | { type: 'market.installed'; items: InstalledItem[] }
  | { type: 'market.installFailed'; kind: MarketKind; id: string; error: string }
  | { type: 'market.localInstalled'; path: string; kind: MarketKind; ids: string[] }
  | { type: 'market.localFailed'; path: string; error: string }
  | ({ type: 'market.localChecked'; path: string } & ({ kind: MarketKind; items: LocalItem[] } | { error: string }))
  | { type: 'extension.marketView'; extensionId: string; item: string; view?: ExtensionView; error?: string }
  | { type: 'search.results'; id: number; query: string; hits: SearchHit[] }
  // Oldest message first. Capped at FIND_LIMIT messages; capped says some were left out.
  | { type: 'find.results'; id: number; chatId: string; query: string; hits: FindHit[]; capped?: boolean }
  // A changes line's file diff, as a unified patch of the file before the turn and as it was when the turn ended; gone
  // when its copies are no longer kept.
  | { type: 'changes.diffed'; id: number; chatId: string; key: string; diff: number; patch?: string; gone?: true }
  // settings: where the user fixes it, as a kothar:settings/<page>#<anchor> link, for the toast's button (debug-notice.ts).
  // request: the chat.create it answers, to the window that sent it; that window's dialog shows it, not a toast.
  // unsaved: the same news as the unsaved message, for a window that doesn't know that one.
  | { type: 'error'; message: string; settings?: string; request?: number; unsaved?: true }
  // To the one window whose click on a permission or question card came after another window had answered it.
  | { type: 'request.answered'; chatId: string; requestId: string }
  // An extension's notification (host.notify); chatId: clicking it opens that chat.
  | { type: 'notify'; extension: string; title: string; body: string; chatId?: string }
  // An extension asks the UI to open one of its panels for the chat (host.showPanel), without taking focus.
  | { type: 'extension.panel.show'; chatId: string; extension: string; panel: string; placement: 'dock' | 'tab' }
  // An extension closes its popup or dock for the chat, if the user has it open there (host.closePanel).
  | { type: 'extension.panel.close'; chatId: string; extension: string; panel: string; placement: 'popup' | 'dock' }
  // An extension opens a chat for the user, after a click in its panel (host.openChat): entry, a log entry to scroll to;
  // panel, one of its docks to open beside it.
  | { type: 'extension.chat.open'; chatId: string; extension: string; entry?: number; panel?: string }
  // The answer to terminal.open: error if no terminal opened.
  | { type: 'terminal.result'; chatId: string; path: string; error?: string }
  // copied: how many files the last copyBack copied back.
  | { type: 'context.copyChanges'; chatId: string; path: string; changes: CopyChange[]; copied?: number; error?: string }
  // The answer to files.check: each path asked about, to its absolute path or null if it isn't there. outside: the
  // absolute paths asked about that exist outside the chat's places (linked to Finder only).
  | { type: 'files.checked'; chatId: string; paths: Record<string, string | null>; outside?: string[] }
  // The answer to file.open in 'viewer', to its sender: the file opener's popup now shows the file, so open it.
  | { type: 'file.shown'; chatId: string; extension: string; panel: string }

// Themes: Default and Glass are built into the UI; any other comes from the marketplace as a plain JSON file, checked
// strictly so a theme is only ever colours and can never carry CSS.
export const THEME_TOKENS = [
  'bg',
  'panel',
  'raised',
  'hover',
  'border',
  'text',
  'muted',
  'faint',
  'accent',
  'on-accent',
  'green',
  'amber',
  'red',
] as const

export type ThemeToken = (typeof THEME_TOKENS)[number]
export type ThemePalette = Record<ThemeToken, string>

// variants: what the theme calls its dark and light palettes, such as Mocha and Latte.
// One thing a folder on this computer would install (market.checkLocal): an extension, or one of its themes.
// background: an extension that keeps running while it's on (ExtensionManifest.background).
export type LocalItem = { id: string; name: string; author?: string; uses?: ExtensionUse[]; background?: true }

export type ThemeFile = {
  id: string
  name: string
  version: string
  author: string
  description: string
  variants?: { dark: string; light: string }
  dark: ThemePalette
  light: ThemePalette
}

// The colours a catalog entry shows before it's installed.
export const PREVIEW_TOKENS = ['accent', 'bg', 'panel', 'text'] as const satisfies readonly ThemeToken[]
export type ThemePreview = Record<'dark' | 'light', Record<(typeof PREVIEW_TOKENS)[number], string>>

export type MarketKind = 'theme' | 'extension'
// What a catalog entry can be: something Kothar installs itself (MarketKind), or a tool or skill that the extension
// filling that Marketplace tab adds (ExtensionMarketKind).
export type CatalogKind = MarketKind | ExtensionMarketKind

// One entry of the marketplace's catalog.json: a pointer to the author's own GitHub repo, whose latest release carries
// what installs (a theme: <id>.json; an extension: manifest.json and main.mjs).
export type CatalogEntry = {
  id: string
  kind: CatalogKind
  name: string
  author: string
  description: string
  repo: string
  // A skill's folder in the repo; a tool's server, read by the extension that adds it.
  path?: string
  server?: Record<string, unknown>
}

// A catalog entry with what its repo's latest release carries, or why that couldn't be read (problem). notes: the start of
// the release's notes, if it has any. background: an extension's manifest says it keeps running while it's on
// (ExtensionManifest.background); read from the release's manifest.json, as uses are, never from the catalog.
// retryAt: with a problem that passes, when asking again may help, in ms: GitHub's reset time when its hourly limit is
// used up, 0 for any time. A problem of the release's own has none.
// asOf: when latest was read, in ms, if it's an older one standing in while nothing answers (retryAt goes with it).
// main: the sha256 of an extension's main.mjs, when the release says it, so an update can be held to the code listed.
export type MarketEntry = CatalogEntry & {
  latest?: { tag: string; version: string; notes?: string; preview?: ThemePreview; uses?: ExtensionUse[]; background?: true; main?: string }
  problem?: string
  retryAt?: number
  asOf?: number
}

// The update the user confirmed: the release and code (main: MarketEntry.latest.main) they were shown, and what it asks
// for beyond the version they turned on (added, background), which the confirmation showed as new.
export type ConfirmedUpdate = { tag: string; version: string; main?: string; added: ExtensionUse[]; background?: true }

// Something installed: from the marketplace (repo and tag), from a folder on this computer (path), or by an older Kothar
// that kept themes as single files (legacy).
export type InstalledItem = {
  kind: MarketKind
  id: string
  name: string
  version: string
  source: 'marketplace' | 'local' | 'legacy'
  repo?: string
  tag?: string
  path?: string
  // When it was first installed and when its files were last written (an update or a copy again), as ISO times; absent
  // for a legacy theme.
  installedAt?: string
  updatedAt?: string
}

// GitHub's compare view from the installed release's tag to the latest one, to read before updating. None for an item
// installed from a folder or by an older Kothar (no tag), from another repo than the catalog's now, or already current.
export function changesUrl(item: InstalledItem, repo: string, latestTag: string): string | undefined {
  if (item.source !== 'marketplace' || !item.tag || item.repo !== repo || item.tag === latestTag) return undefined
  return `https://github.com/${repo}/compare/${encodeURIComponent(item.tag)}...${encodeURIComponent(latestTag)}`
}

// What a community extension can say it uses, as the user reads it before install. The keys are ExtensionUse, in this
// order.
export const EXTENSION_USES: Record<ExtensionUse, string> = {
  run: 'Runs programs on your computer',
  network: 'Reaches the internet',
  files: 'Reads or writes your files',
  browser: 'Reads and acts on pages in your signed-in Chrome',
  setup: 'Installs software it needs',
  mcpServers: 'Starts MCP servers for agents',
  permissions: 'Approves or denies agents\' requests for you',
  sendMessages: 'Sends messages and starts chats as you',
  reviewSubagents: 'Merges or discards subagents\' changes for you',
  accounts: 'Sees and switches your engine accounts',
  models: 'Makes model calls on your accounts',
  memory: 'Decides what agents remember of each chat',
  chatFiles: 'Keeps files with each chat',
  readChats: 'Reads your chats',
  transforms: 'Rewrites your messages or agents\' replies',
  instructions: 'Adds to every agent\'s instructions',
  tools: 'Gives agents tools',
  events: 'Watches chats as they run',
  chats: 'Adds chats of its own',
  panels: 'Adds panels',
  commands: 'Adds commands',
  settings: 'Has settings',
}

// Each use as a short tag (1–3 words), as the install and turn-on confirms and an extension's page show it; the sentence
// above is the tag's tooltip. Generated from the manifest's uses, so an extension's maker writes no words for it.
export const EXTENSION_USE_TAGS: Record<ExtensionUse, string> = {
  run: 'Programs',
  network: 'Network',
  files: 'Your files',
  browser: 'Browser',
  setup: 'Installs software',
  mcpServers: 'MCP servers',
  permissions: 'Answers approvals',
  sendMessages: 'Sends as you',
  reviewSubagents: 'Subagent changes',
  accounts: 'Engine accounts',
  models: 'Model calls',
  memory: 'Memory',
  chatFiles: 'Chat files',
  readChats: 'Your chats',
  transforms: 'Rewrites messages',
  instructions: 'Agent instructions',
  tools: 'Agent tools',
  events: 'Chat activity',
  chats: 'Own chats',
  panels: 'Panels',
  commands: 'Commands',
  settings: 'Settings',
}

/**
 * A space whose files couldn't be read at start (a chat.json or log cut short by a crash or a full disk). It's left out
 * of the chats and its folder left as it is, so it can be recovered; the sidebar lists it so it never just vanishes.
 * name: what its chat.json still shows, else "Unnamed space". dir: its folder. reason: what's wrong, naming the file.
 */
export type DamagedSpace = { id: string; name: string; dir: string; reason: string }

/**
 * Text without the invisible controls that change which way it reads (U+061C, U+200E-200F, U+202A-202E,
 * U+2066-2069), so a name can't show reversed: typed "evil" read as "live" after U+202E.
 */
export const withoutBidiControls = (text: string) => text.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')

/** A plain object: not null and not an array. Here, not in util.ts, because the window loads this file and util.ts uses node:fs. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const isExtensionUse = (use: unknown): use is ExtensionUse =>typeof use === 'string' && Object.hasOwn(EXTENSION_USES, use)

// In EXTENSION_USES order, so lists read the same everywhere.
export const sortUses = (uses: Iterable<ExtensionUse>) => {
  const set = new Set(uses)
  return (Object.keys(EXTENSION_USES) as ExtensionUse[]).filter((use) => set.has(use))
}

export const previewOf = (theme: ThemeFile): ThemePreview => ({
  dark: Object.fromEntries(PREVIEW_TOKENS.map((token) => [token, theme.dark[token]])) as ThemePreview['dark'],
  light: Object.fromEntries(PREVIEW_TOKENS.map((token) => [token, theme.light[token]])) as ThemePreview['light'],
})

/** An installed font (GET /fonts, system-fonts.ts): its family name and the weights (100–900) it has, empty if unknown. */
export type SystemFont = { family: string; weights: number[] }
