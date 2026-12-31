// Friendly labels for Kothar's own tools in a chat's tool rows. The open row shows the tool's real name, its full
// arguments and output: a label only adds words, it never hides what was called.
import type { ToolKind } from '@kothar/extension-api'

/** A short label for the row, and an optional detail drawn from the call's arguments. */
type ToolLabel = { label: string; detail?: string }

// Engines name an MCP server's tools in their own ways: mcp__kothar__x (Claude Code, Codex, pi), kothar_x,
// kothar/x or kothar.x (ACP agents).
const KOTHAR_TOOL = /^(?:mcp__kothar__|kothar[_/.])([a-z_]+)$/

/** The bare name of a Kothar tool (spawn_subagent), or undefined for any other tool. */
export function kotharToolName(name: string): string | undefined {
  return KOTHAR_TOOL.exec(name)?.[1]
}

/**
 * Kothar tools whose call puts a live card in the chat (an extension's note view), which then stands for the call:
 * the call's own row doesn't show beside it (state.ts, foldSteps). Without the card (the call failed, or is still
 * running) the row shows as any other.
 */
export const CARD_OF_TOOL: Readonly<Record<string, { extension: string; view: string }>> = {
  submit_plan: { extension: 'plan', view: 'plan-card' },
}

type Args = Record<string, unknown>
type Labeler = (args: Args, chatName: (chatId: string) => string) => ToolLabel

const text = (value: unknown): string | undefined => {
  if (typeof value === 'number') return String(value)
  if (typeof value !== 'string') return undefined
  const line = value.replace(/\s+/g, ' ').trim()
  return line || undefined
}

const quoted = (value: unknown) => {
  const t = text(value)
  return t === undefined ? undefined : `"${t}"`
}

const labeled = (label: string, detail?: string): ToolLabel => (detail === undefined ? { label } : { label, detail })

const reviewed: Labeler = (a, name) => {
  const verb = { merge: 'Merged', squash: 'Squashed', discard: 'Discarded', keep: 'Kept' }[String(a.action)]
  return labeled(`${verb ?? 'Reviewed'} subagent ${name(String(a.workerId ?? ''))}`)
}

// What browser_act did, by its action; any other action is a click.
const ACTED: Record<string, string> = { type: 'Typed on', scroll: 'Scrolled', wait: 'Waited on', drag: 'Dragged on' }

const LABELS: Record<string, Labeler> = {
  // Workers and other chats
  spawn_subagent: (a) => labeled('Started subagent', text(a.task)),
  // Its old name, still offered and in older chats' logs.
  spawn_worker: (a) => labeled('Started subagent', text(a.task)),
  send_message: (a, name) => labeled(`Sent message to ${name(String(a.chatId ?? ''))}`, text(a.text)),
  read_chat: (a, name) => labeled(`Read chat ${name(String(a.chatId ?? ''))}`),
  list_chats: () => labeled('Listed chats'),
  stop_chat: (a, name) => labeled(`Stopped ${name(String(a.chatId ?? ''))}`),
  review_subagent: (a, name) => reviewed(a, name),
  // Its old name, still offered and in older chats' logs.
  review_worker: (a, name) => reviewed(a, name),
  // The card under it says what the user answered.
  create_chat: (a) => labeled('Asked to make a space', text(a.name)),
  // Memory
  zoom: (a) => labeled('Opened memory', text(a.id)),
  date: (a) => labeled('Looked up date', text(a.id)),
  search: (a) => labeled('Searched memory', quoted(a.query)),
  ask_user: (a) => {
    const first = Array.isArray(a.questions) ? (a.questions[0] as Args | undefined) : undefined
    const more = Array.isArray(a.questions) && a.questions.length > 1 ? ` (+${a.questions.length - 1} more)` : ''
    const question = text(first?.question)
    return labeled('Asked you', question === undefined ? undefined : `${question}${more}`)
  },
  forget: (a) => labeled('Asked to forget messages', Array.isArray(a.ids) ? a.ids.join(', ') : undefined),
  // Notes
  list_notes: () => labeled('Listed notes'),
  search_notes: (a) => labeled('Searched notes', quoted(a.query)),
  read_note: (a) => labeled('Read note', text(a.name)),
  write_note: (a) => labeled('Wrote note', text(a.name)),
  delete_note: (a) => labeled('Deleted note', text(a.name)),
  // Processes
  start_process: (a) => labeled(`Started process${text(a.name) ? ` ${text(a.name)}` : ''}`, text(a.command)),
  list_processes: () => labeled('Listed processes'),
  read_output: (a) => labeled('Read output of', text(a.id)),
  stop_process: (a) => labeled('Stopped process', text(a.id)),
  // Browser
  browser_open: (a) => labeled('Opened', text(a.url)),
  browser_snapshot: () => labeled('Read the page'),
  browser_find: (a) => labeled('Searched the page for', quoted(a.text)),
  browser_console: () => labeled('Read the console'),
  browser_network: (a) => labeled('Read network requests', text(a.request) || text(a.filter)),
  browser_act: (a) =>
    Array.isArray(a.steps)
      ? labeled(`Did ${a.steps.length} step${a.steps.length === 1 ? '' : 's'} on the page`)
      : labeled(`${ACTED[a.action as string] ?? 'Clicked on'} the page`, a.action === 'type' ? quoted(a.text) : a.action === 'wait' ? quoted(a.text) || text(a.selector) : undefined),
  browser_type: (a) => labeled('Typed on the page', quoted(a.text)),
  browser_screenshot: () => labeled('Took a screenshot'),
  browser_tabs: () => labeled('Checked browser tabs'),
  browser_upload: () => labeled('Uploaded a file'),
  browser_eval: () => labeled('Ran a script on the page'),
  browser_cdp: (a) => labeled('Sent a DevTools command', text(a.method)),
  ask_user_in_browser: () => labeled('Asked you in the browser'),
  show_browser: () => labeled('Showed the browser'),
  // Artifacts
  create_artifact: (a) => labeled('Made artifact', text(a.title)),
  update_artifact: (a) => labeled('Updated artifact', text(a.artifact)),
  list_artifacts: () => labeled('Listed artifacts'),
  read_artifact: (a) => labeled('Read artifact', text(a.artifact)),
  // Plan
  // Shows only when no plan card follows the call (it failed, or is still running): see CARD_OF_TOOL.
  submit_plan: (a) => {
    const steps = Array.isArray(a.steps) ? a.steps.length : 0
    return labeled(steps ? `Submitted plan · ${steps} step${steps === 1 ? '' : 's'}` : 'Submitted plan')
  },
  update_plan_step: (a) => labeled('Updated plan step', [text(a.step), text(a.status)].filter(Boolean).join(': ') || undefined),
  read_plan: () => labeled('Read plan'),
  // Skills
  read_skill: (a) => labeled(text(a.name) ? `Read skill ${text(a.name)}` : 'Read skill'),
  read_skill_file: (a) => labeled('Read skill file', [text(a.name), text(a.file)].filter(Boolean).join(' / ') || undefined),
  // As with create_chat, the card says what the user answered.
  create_skill: (a) => labeled('Asked to save a skill', text(a.name)),
  // Learned (Memory)
  learn: (a) => labeled('Learned', text(a.text)),
  forget_learned: (a) => labeled('Forgot learned line', text(a.line)),
  // MCP servers
  mcp_servers: (a) =>
    a.action === 'set'
      ? labeled(`Turned ${a.on === false ? 'off' : 'on'} MCP server`, text(a.server))
      : labeled('Checked MCP servers'),
  // Deep research
  deep_research: (a) => labeled('Started deep research', text(a.question)),
}

// Every label above leads with what the call did, in the past tense. A call that hasn't done it (still running or
// waiting for a yes, or it failed, was denied or stopped) leads with the plain verb instead: "Start process web",
// never "Started process web" over a red Failed.
export const PLAIN_VERBS: Readonly<Record<string, string>> = {
  Started: 'Start',
  Sent: 'Send',
  Read: 'Read',
  Listed: 'List',
  Stopped: 'Stop',
  Merged: 'Merge',
  Squashed: 'Squash',
  Discarded: 'Discard',
  Kept: 'Keep',
  Reviewed: 'Review',
  Created: 'Create',
  Opened: 'Open',
  'Looked up': 'Look up',
  Searched: 'Search',
  Asked: 'Ask',
  Wrote: 'Write',
  Deleted: 'Delete',
  Edited: 'Edit',
  Typed: 'Type',
  Scrolled: 'Scroll',
  Waited: 'Wait',
  Dragged: 'Drag',
  Clicked: 'Click',
  Did: 'Do',
  Took: 'Take',
  Checked: 'Check',
  Uploaded: 'Upload',
  Ran: 'Run',
  Showed: 'Show',
  Made: 'Make',
  Updated: 'Update',
  Submitted: 'Submit',
  Learned: 'Learn',
  Forgot: 'Forget',
  Turned: 'Turn',
}

const PAST = new RegExp(`^(${Object.keys(PLAIN_VERBS).join('|')})(?= |$)`)

const leading = (label: string, done: boolean) => (done ? label : label.replace(PAST, (verb) => PLAIN_VERBS[verb]!))

/**
 * What an engine's own tool did, by its kind and in the same tenses, for beside its command, path or query: "Ran",
 * "Searched for". Undefined for any other tool (an MCP server's, one of a kind these words don't fit), which keeps its name.
 */
export function stepLabel(name: string, kind: ToolKind | undefined, summary: string, done: boolean): string | undefined {
  if (kotharToolName(name) !== undefined || name.startsWith('mcp__')) return undefined
  const labels: Partial<Record<StepGroup, string>> = {
    shell: 'Ran',
    search: 'Searched for',
    read: 'Read',
    edit: 'Edited',
    // Engines count a web search as a fetch: only an address is a page.
    fetch: /^\w+:\/\//.test(summary) ? 'Opened page' : 'Searched the web for',
  }
  const label = labels[stepGroup(name, kind)]
  return label && leading(label, done)
}

/**
 * The friendly label for a known Kothar tool call, or undefined for any other tool (engine tools, other MCP
 * servers, Kothar tools without a label yet), which keep today's row. chatName turns a chat id into its name. done:
 * whether the call did what it says (its row is done); otherwise the label leads with the plain verb.
 */
export function toolLabel(name: string, input: unknown, chatName: (chatId: string) => string = (id) => id, done = true): ToolLabel | undefined {
  const bare = kotharToolName(name)
  const labeler = bare === undefined ? undefined : LABELS[bare]
  if (!labeler) return undefined
  const args = input && typeof input === 'object' && !Array.isArray(input) ? (input as Args) : {}
  const said = labeler(args, chatName)
  return { ...said, label: leading(said.label, done) }
}

/** The tools that have a label, for tests. */
export const LABELED_TOOLS: readonly string[] = Object.keys(LABELS)

/**
 * Why a call failed, in one line, from its output: the error's first line, without the wrapping some engines add
 * (<tool_use_error>, "Error:"). Undefined when the output says nothing.
 */
export function failureLine(output: string): string | undefined {
  for (const raw of output.split('\n')) {
    const line = raw
      .replace(/<\/?tool_use_error>/g, '')
      .replace(/^\s*(?:MCP error -?\d+:\s*)?(?:Error:\s*)?/i, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (line) return line
  }
  return undefined
}

/**
 * What a step did, for a turn's folded steps (step-summary.ts): the kind every engine shares, except that Kothar's own
 * tools, which every engine sees as an MCP server's, say what they're for (a subagent started, the browser, memory).
 */
export type StepGroup = ToolKind | 'subagent' | 'browser' | 'memory'

const KOTHAR_GROUPS: Record<string, StepGroup> = {
  spawn_subagent: 'subagent',
  spawn_worker: 'subagent',
  zoom: 'memory',
  date: 'memory',
  search: 'memory',
  read_note: 'read',
  read_artifact: 'read',
  read_skill: 'read',
  read_skill_file: 'read',
  search_notes: 'search',
}

// Engines' own tool names, for an item that came without its kind (built by hand, or from an old log).
const ENGINE_KINDS: Record<string, ToolKind> = {
  bash: 'shell',
  shell: 'shell',
  edit: 'edit',
  multiedit: 'edit',
  write: 'edit',
  apply_patch: 'edit',
  notebookedit: 'edit',
  read: 'read',
  view_image: 'read',
  grep: 'search',
  glob: 'search',
  websearch: 'search',
  webfetch: 'fetch',
}

export function stepGroup(name: string, kind?: ToolKind): StepGroup {
  const bare = kotharToolName(name)
  if (bare !== undefined) return KOTHAR_GROUPS[bare] ?? (bare.startsWith('browser_') || bare.endsWith('_in_browser') || bare === 'show_browser' ? 'browser' : 'mcp')
  return kind ?? ENGINE_KINDS[name.toLowerCase()] ?? (name.startsWith('mcp__') ? 'mcp' : 'other')
}

/** A call's full arguments, as shown when its row is open: pretty JSON, or the engine's summary without them. */
export function rawArguments(input: unknown, summary: string): string {
  if (input === undefined) return summary
  try {
    return JSON.stringify(input, null, 2) ?? summary
  } catch {
    return summary
  }
}
