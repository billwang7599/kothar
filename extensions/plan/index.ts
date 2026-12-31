// Plan: plan first, then build, the same on every engine. The "Plan first" mode in the composer makes the turn it's sent
// with read only, and the turns after while the plan it hands in waits for the user (TurnOptions, enforced by Kothar's
// sandbox and permission answers), and runs them on the Planning model list. The agent hands in a structured plan with
// submit_plan; the amber bar asks the user to approve, edit or cancel it. Approving carries the turn on with the chat's
// usual permissions and the plan in the agent's instructions, and the agent ticks steps off with update_plan_step as
// the Plan tab follows along.
// Only the public extension API. Each chat's plan is in its chat storage, so it goes when the chat (or its space) does.
import type {
  ChatDetail,
  ChatSummary,
  Extension,
  ExtensionAction,
  ExtensionContext,
  ExtensionHost,
  ExtensionListItem,
  ExtensionPanel,
  ExtensionView,
  TurnOptions,
} from '@kothar/extension-api'
import { stepList, stepRows, withoutCodeMarks } from './steps-view.ts'

export const PLAN_FILE = 'plan.json'
export const TOGGLE = 'plan'
export const TAB = 'plan'
// The plan in full (goal, steps, files, risks, tests and its choices), in a popup over the chat. The tab is a menu:
// one row per plan, which opens this.
export const POPUP = 'plan-view'
// The plan's live card in the chat, put there when it's handed in (its key is the plan's createdAt): the plan in full
// with Approve, Edit, Choose steps and Cancel under it while it waits, then its status and progress.
export const CARD = 'plan-card'
// An approved or cancelled plan's card lists its steps only up to this many; a longer one shows its progress.
const CARD_STEPS = 6

export type StepStatus = 'todo' | 'done' | 'skipped'
export type PlanStep = { text: string; status: StepStatus; note?: string }
// proposed: handed in, waiting for the user. approved: being carried out. cancelled: the user said no.
export type PlanStatus = 'proposed' | 'approved' | 'cancelled'
export type Plan = {
  goal: string
  files: string[]
  steps: PlanStep[]
  risks: string[]
  tests: string
  status: PlanStatus
  createdAt: string
  approvedAt?: string
}

export const READ_ONLY_REASON =
  'Plan first is on, so this turn is read only: read and search to understand the change, then hand in a plan with ' +
  'submit_plan. Nothing can be edited until the user approves it.'

export const PARTLY_APPROVED_PROMPT =
  'The user approved only some steps of your plan. Do only those; the ones they sent back are marked skipped, with ' +
  'their note. When the approved steps are done, say how you would change the sent-back steps, so the user can decide.'

export const APPROVED_PROMPT =
  'The user approved your plan (it is in your instructions). Carry it out now, step by step, with your usual ' +
  'permissions. After each step, call update_plan_step with its number and done or skipped, and a short note.'

// The text the planning turn gets; without Kothar's tools, the words about submit_plan are left out.
export const PLANNING_INSTRUCTIONS = [
  'Plan first is on. This turn is read only: Kothar refuses edits and commands that change anything, so don’t try them.',
  'Read and search the code to understand the change, then hand in a plan by calling submit_plan once: the goal, the ' +
    'files you will touch, ordered steps, the risks, and how you will test it.',
  'Keep your reply short: the user reviews the plan itself and approves, edits or cancels it.',
].join('\n')
const SUBMIT_WORDS = ' by calling submit_plan once'
export const PLANNING_WORKER_INSTRUCTIONS =
  'Your lead is planning, so this turn is read only. Read and report what you find; change nothing.'
export const APPROVED_INSTRUCTIONS = 'The user approved this plan. Carry it out in order.'
export const APPROVED_WORKER_INSTRUCTIONS =
  'Your lead is working through this approved plan. Do the step or steps your task names, and nothing else of it.'
export const STEPS_INSTRUCTIONS =
  'After each step, call update_plan_step with its number and done or skipped (with a short note). If you lose track, read_plan shows it.'

// Its prompts (Settings → Plan → Prompts).
export const PROMPTS: NonNullable<Extension['prompts']> = [
  {
    id: 'planning',
    label: 'While Plan first is on',
    text: PLANNING_INSTRUCTIONS,
    where: 'instructions',
    description: 'Without Kothar’s tools, “ by calling submit_plan once” is left out.',
  },
  { id: 'planning-worker', label: 'A subagent while its space plans', text: PLANNING_WORKER_INSTRUCTIONS, where: 'instructions' },
  {
    id: 'approved',
    label: 'Once a plan is approved',
    text: APPROVED_INSTRUCTIONS,
    where: 'instructions',
    description: 'The step tracking line and the plan follow it.',
  },
  {
    id: 'approved-worker',
    label: 'A subagent while its space carries out a plan',
    text: APPROVED_WORKER_INSTRUCTIONS,
    where: 'instructions',
    description: 'The step tracking line and the plan follow it.',
  },
  { id: 'steps', label: 'Tracking steps (with Kothar’s tools)', text: STEPS_INSTRUCTIONS, where: 'instructions' },
  { id: 'approved-message', label: 'Sent to start the work on Approve', text: APPROVED_PROMPT, where: 'message' },
  {
    id: 'partly-approved-message',
    label: 'Sent to start the work when only some steps are approved',
    text: PARTLY_APPROVED_PROMPT,
    where: 'message',
    description: 'The step numbers approved and sent back, and the user’s note, follow it.',
  },
  {
    id: 'read-only-reason',
    label: 'Told the agent when Plan first refuses a change',
    text: READ_ONLY_REASON,
    where: 'message',
  },
]

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string) => {
  const fallback = PROMPTS.find((prompt) => prompt.id === id)!.text
  return typeof host?.prompt === 'function' ? host.prompt(id) : fallback
}

const STATUSES: StepStatus[] = ['todo', 'done', 'skipped']
const isText = (value: unknown): value is string => typeof value === 'string'
const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' ')
// A list's entries: each one of an array, on one line since the edit form shows one per line, or a text's lines.
const lines = (value: unknown): string[] =>
  (Array.isArray(value) ? value : isText(value) ? value.split('\n') : [])
    .filter(isText)
    .map((line) => oneLine(line).replace(/^(?:[-*]\s+|\d+[.)]\s+|\[[ x]\]\s+)/i, '').trim())
    .filter(Boolean)

/** The plan in a plan.json, or undefined for a missing or broken one. */
export function parsePlan(text: string | undefined): Plan | undefined {
  if (!text) return undefined
  try {
    const raw = JSON.parse(text) as Partial<Plan>
    if (!isText(raw.goal) || !Array.isArray(raw.steps) || !isText(raw.createdAt)) return undefined
    const steps = raw.steps.flatMap((step): PlanStep[] =>
      step && isText(step.text)
        ? [{ text: oneLine(step.text), status: STATUSES.includes(step.status) ? step.status : 'todo', ...(isText(step.note) && step.note && { note: step.note }) }]
        : [],
    )
    const status: PlanStatus = raw.status === 'approved' || raw.status === 'cancelled' ? raw.status : 'proposed'
    return {
      goal: raw.goal,
      files: lines(raw.files),
      steps,
      risks: lines(raw.risks),
      tests: isText(raw.tests) ? raw.tests : '',
      status,
      createdAt: raw.createdAt,
      ...(isText(raw.approvedAt) && { approvedAt: raw.approvedAt }),
    }
  } catch {
    return undefined
  }
}

/**
 * A plan from submit_plan's input (or the edit form's), or why it isn't one. Steps keep the status of a step with the
 * same text in `before`, repeated ones in order, so editing a plan doesn't untick what's done.
 */
export function planFrom(
  input: Record<string, unknown>,
  options: { requireTests: boolean; now: Date; before?: Plan },
): Plan | { error: string; field: 'goal' | 'steps' | 'tests' } {
  const goal = isText(input.goal) ? input.goal.trim() : ''
  if (!goal) return { error: 'A plan needs a goal: one or two sentences on what the change is for.', field: 'goal' }
  const texts = lines(input.steps)
  if (!texts.length) return { error: 'A plan needs at least one step.', field: 'steps' }
  const tests = isText(input.tests) ? input.tests.trim() : lines(input.tests).join('\n')
  if (options.requireTests && !tests) {
    return {
      error: 'A plan needs a tests step: say how the change will be tested (which tests to add or run, and what to check by hand).',
      field: 'tests',
    }
  }
  const kept = [...(options.before?.steps ?? [])]
  const steps = texts.map((text): PlanStep => {
    const at = kept.findIndex((step) => step.text === text)
    const [old] = at < 0 ? [] : kept.splice(at, 1)
    return old ? { ...old } : { text, status: 'todo' }
  })
  const before = options.before
  return {
    goal,
    files: lines(input.files),
    steps,
    risks: lines(input.risks),
    tests,
    status: before?.status ?? 'proposed',
    createdAt: before?.createdAt ?? options.now.toISOString(),
    ...(before?.approvedAt && { approvedAt: before.approvedAt }),
  }
}

export const doneCount = (plan: Plan) => plan.steps.filter((step) => step.status !== 'todo').length
export const progressOf = (plan: Plan) => `${doneCount(plan)} of ${plan.steps.length}`

/** The Plan tab's count, such as "2 done, 1 skipped, 3 to go": skipped steps never count as done. */
export function progressText(plan: Plan): string {
  const count = (status: StepStatus) => plan.steps.filter((step) => step.status === status).length
  const [done, skipped, todo] = [count('done'), count('skipped'), count('todo')]
  if (plan.status === 'proposed' || (!done && !skipped)) return `${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}`
  return [`${done} done`, ...(skipped ? [`${skipped} skipped`] : []), ...(todo ? [`${todo} to go`] : [])].join(', ')
}

/**
 * A plan's short title: its goal's first line, cut at a word to about max characters, with … when more follows. Titles
 * are plain words, so code in one loses its backticks.
 */
export function titleOf(goal: string, max = 56): string {
  const all = withoutCodeMarks(goal.trim())
  const first = all.split('\n').find((line) => line.trim())?.trim() ?? ''
  const more = first.length < all.length
  if (first.length <= max) return more ? `${first} …` : first
  // Up to the last whole word that fits; a single word longer than max is cut where it reaches max.
  const words = first.slice(0, max + 1).replace(/\s+\S*$/, '')
  const cut = (words.length <= max ? words : first.slice(0, max)).replace(/[\s,;:.–—-]+$/, '')
  return `${cut}…`
}

/** The tab's short count: "3 steps" until work starts, then "2 of 3 done" (skipped steps count as done with). */
export const shortProgress = (plan: Plan) =>
  plan.status === 'approved' && doneCount(plan)
    ? `${doneCount(plan)} of ${plan.steps.length} done`
    : `${plan.steps.length} step${plan.steps.length === 1 ? '' : 's'}`

const WORDS: Record<StepStatus, string> = { todo: 'To do', done: 'Done', skipped: 'Skipped' }
const TONES: Record<StepStatus, 'success' | 'muted'> = { todo: 'muted', done: 'success', skipped: 'muted' }

const MARKS: Record<StepStatus, string> = { todo: '[ ]', done: '[x]', skipped: '[~]' }

/** The plan as Markdown, for the agent's instructions, read_plan and Copy. */
export function planMarkdown(plan: Plan): string {
  const parts = [`# Plan: ${plan.goal}`, `Status: ${plan.status}, ${progressOf(plan)} steps done or skipped.`]
  if (plan.files.length) parts.push(`## Files\n${plan.files.map((f) => `- ${f}`).join('\n')}`)
  const step = (s: PlanStep, i: number) =>
    `${i + 1}. ${MARKS[s.status]} ${s.text}${s.status === 'skipped' ? ' (skipped)' : ''}${s.note ? ` — ${s.note}` : ''}`
  parts.push(`## Steps\n${plan.steps.map(step).join('\n')}`)
  if (plan.risks.length) parts.push(`## Risks\n${plan.risks.map((r) => `- ${r}`).join('\n')}`)
  if (plan.tests) parts.push(`## Tests\n${plan.tests}`)
  return parts.join('\n\n')
}

/** A plan's status as a badge, in its tab row, its popup and the popup's list. */
const PLAN_BADGES = (plan: Plan): { text: string; tone: 'accent' | 'warning' | 'muted' | 'success' } =>
  plan.status === 'proposed'
    ? { text: 'Waiting for you', tone: 'warning' }
    : plan.status === 'cancelled'
      ? { text: 'Cancelled', tone: 'muted' }
      : doneCount(plan) === plan.steps.length
        ? { text: 'Done', tone: 'success' }
        : { text: 'Approved', tone: 'accent' }

/**
 * The plan's goal: a short one is a heading, before the plan is approved and after; a long one is text, whole while the
 * plan shows in full (not cut and then repeated), and cut to max characters where only its progress does.
 */
const goalView = (plan: Plan, max?: number): ExtensionView => {
  const title = titleOf(plan.goal)
  if (title === withoutCodeMarks(plan.goal.trim())) return { type: 'heading', text: title }
  return max === undefined ? { type: 'markdown', text: plan.goal } : { type: 'text', text: titleOf(plan.goal, max) }
}

/**
 * The numbered steps; once the work starts, each with its status and the next one marked. The number is a step's one
 * marker: its status is the word beside it, not a second glyph before the number.
 */
function stepsView(plan: Plan): ExtensionView {
  if (plan.status !== 'approved') return stepList(plan.steps)
  const next = plan.steps.findIndex((step) => step.status === 'todo')
  return stepRows(plan.steps, (i) => {
    const { status } = plan.steps[i]!
    return [i === next ? { type: 'badge', text: 'Next', tone: 'accent' } : { type: 'badge', text: WORDS[status], tone: TONES[status] }]
  })
}

/**
 * Files, risks and tests, each a flat section that folds (a line above it, no box: the plan is already in a card in the
 * chat, and a box in it was a box in a box). waiting: on the card of a plan that waits, where only Risks starts open:
 * they, the goal and the steps are what's being approved, and the choices under them stay in view.
 */
const detailsView = (plan: Plan, waiting = false): ExtensionView[] => [
  ...(plan.files.length ? [{ type: 'section' as const, title: `Files (${plan.files.length})`, ...(waiting && { open: false }), children: plan.files.map((f): ExtensionView => ({ type: 'text', text: f, mono: true, small: true })) }] : []),
  ...(plan.risks.length ? [{ type: 'section' as const, title: `Risks (${plan.risks.length})`, children: [{ type: 'markdown' as const, text: plan.risks.map((r) => `- ${r}`).join('\n') }] }] : []),
  ...(plan.tests ? [{ type: 'section' as const, title: 'Tests', ...(waiting && { open: false }), children: [{ type: 'markdown' as const, text: plan.tests }] }] : []),
]

// A worker works on the plan of the chat at the top, its lead's or its lead's lead's; everyone else on their own.
const ownerOf = (host: ExtensionHost, chat: Pick<ChatSummary, 'id' | 'parentId'>): string => {
  if (chat.parentId === undefined) return chat.id
  const lead = host.chat(chat.parentId)
  return lead ? ownerOf(host, lead) : chat.parentId
}

/** A plan.json that's there but doesn't read as a plan: cut short by a crash or a full disk, or edited by hand. */
export const isDamagedPlan = (text: string | undefined) => text !== undefined && parsePlan(text) === undefined

// What the card and the tab say for a damaged plan.json: no plan to act on, but not one the user cleared either.
export const DAMAGED_TEXT = 'This plan couldn’t be read: its file is damaged. It’s kept in the space’s folder as plan.json.'

function store(host: ExtensionHost, chatId: string) {
  const storage = host.chatStorage(chatId)
  // A damaged plan.json is never written over or removed unseen: it's copied aside first, so it can still be recovered.
  const keepDamaged = () => {
    const text = storage.read(PLAN_FILE)
    if (!isDamagedPlan(text)) return
    storage.write(`plan.damaged-${host.now().toISOString().replace(/[:.]/g, '-')}.json`, text!)
  }
  return {
    read: () => parsePlan(storage.read(PLAN_FILE)),
    damaged: () => isDamagedPlan(storage.read(PLAN_FILE)),
    write: (plan: Plan) => {
      keepDamaged()
      storage.write(PLAN_FILE, JSON.stringify(plan, null, 2) + '\n')
    },
    remove: () => {
      keepDamaged()
      storage.remove(PLAN_FILE)
    },
  }
}

// Planning: the mode was sent with the running turn's message, or a plan it handed in still waits for the user (so a
// message written back about it plans again, as the mode is one-shot and went off once that first message took it).
// A worker plans for as long as the message it works for does, though the lead's own turn may be over.
const planOn = (host: ExtensionHost, chat: Pick<ChatSummary, 'id' | 'parentId'>) => {
  const owner = ownerOf(host, chat)
  try {
    if (host.toggled(owner, TOGGLE, { lastMessage: owner !== chat.id })) return true
  } catch {
    return false
  }
  return store(host, owner).read()?.status === 'proposed'
}

// Chats with a space to plan changes in, that the user types in: not one that keeps no context (Home), not workers.
const isUsersChat = (chat: Pick<ChatDetail, 'keepsContext' | 'worker'>) => chat.keepsContext && !chat.worker

// The amber bar: just that a plan waits. The plan and its choices are on its card in the chat, so they show once, and
// the bar's one button scrolls up to it.
export const WAIT_TEXT = 'Plan ready'
export const SHOW_PLAN = { id: 'show', label: 'Show plan', primary: true, hint: 'Scroll up to it in the chat' }
// The Inbox's card also offers Approve, the card's own approve, so a plan can start from there; Edit, Choose steps and
// Cancel stay on the plan's card in the chat, which Show plan opens. The bar above the composer doesn't show it. It's the
// Inbox card's one primary: what the user came to the Inbox to do. Show plan shows as a ghost beside it there.
export const APPROVE_FROM_INBOX = { id: 'approve', label: 'Approve', primary: true, inbox: true, hint: 'Start the work with this plan' }

// The card's note in the chat's log, for scrolling to it.
const cardEntry = (host: ExtensionHost, chatId: string, key: string) => {
  const at = host.read(chatId).findLastIndex((e) => e.type === 'extension.note' && e.view?.id === CARD && e.view.key === key)
  return at < 0 ? undefined : at
}

/** The steps the user approved and sent back, by number from 1, and their note, for the partly-approved message. */
export function partlyApprovedText(prompt: string, approved: number[], sentBack: number[], note: string): string {
  const list = (n: number[]) => (n.length === 1 ? `step ${n[0]}` : `steps ${n.slice(0, -1).join(', ')} and ${n.at(-1)}`)
  const lines = [prompt, '', `Approved: ${list(approved)}.`, `Sent back: ${list(sentBack)}.`]
  if (note) lines.push(`The user's note on them: ${note}`)
  return lines.join('\n')
}

// Asked before a waiting plan is cancelled, from its bar or the Plan tab's menu.
const CANCEL_CONFIRM = {
  text: 'Cancel this plan?',
  body:
    'The chat stops waiting, and the agent isn’t told. The plan stays here as Cancelled. ' +
    'Messages you queued, and your next one, run with your usual permissions.',
  ok: 'Cancel plan',
  danger: true,
}

export function createPlanExtension(): Extension {
  // Chats whose turn handed in a plan, so its end shows the bar.
  const handedIn = new Set<string>()
  // Chats where the user wrote back to a waiting plan: if the turn that answers ends with the plan still waiting (the agent
  // only answered a question), the bar comes back, so the Inbox and the sidebar still say the plan waits.
  const wroteBack = new Set<string>()
  // Chats whose Plan tab shows the edit form. A waiting plan's bar stays up meanwhile, so the agent keeps waiting.
  const editing = new Set<string>()
  // Chats whose Plan tab is choosing which steps to approve: the indexes of the steps it would send back.
  const choosing = new Map<string, Set<number>>()

  // keep: a plan waiting for the user still waits after Kothar restarts (as Reconnect's pause does), so the Inbox lists it
  // and the space keeps its waiting dot, as its card still says Waiting for you. What the wait needs is plan.json.
  const showWait = (host: ExtensionHost, chatId: string) => {
    host.wait(chatId, {
      text: WAIT_TEXT,
      buttons: [SHOW_PLAN, APPROVE_FROM_INBOX],
      keep: true,
    })
  }

  // The plan's choices, under it on its card while it waits.
  const choices = (): ExtensionView => ({
    type: 'row',
    children: [
      { type: 'button', label: 'Approve', variant: 'primary', action: { name: 'approve' }, hint: 'Start the work with this plan' },
      { type: 'button', label: 'Edit', action: { name: 'edit' }, hint: 'It waits until you approve it' },
      { type: 'button', label: 'Choose steps', action: { name: 'choose' }, hint: 'Send some back with a note' },
      { type: 'button', label: 'Cancel', variant: 'ghost', action: { name: 'cancel' }, hint: 'Drops this plan', confirm: CANCEL_CONFIRM },
    ],
  })

  const approve = (host: ExtensionHost, chatId: string) => {
    const plans = store(host, chatId)
    const plan = plans.read()
    if (!plan || plan.status !== 'proposed') return
    plans.write({ ...plan, status: 'approved', approvedAt: host.now().toISOString() })
    editing.delete(chatId)
    choosing.delete(chatId)
    host.setToggle(chatId, TOGGLE, false)
    host.endWait(chatId)
    host.refresh(chatId)
    try {
      host.continue(chatId, promptOf(host, 'approved-message'))
    } catch {
      // The chat moved on (a queued message started): that turn runs with the plan in its instructions anyway.
      host.note(chatId, 'Plan approved. The next turn carries it out.', { panel: TAB })
    }
  }

  // Approves the steps the user kept and marks the rest skipped with their note, then starts the work on the kept ones.
  const approveSome = (host: ExtensionHost, chatId: string, note: string) => {
    const plans = store(host, chatId)
    const plan = plans.read()
    const back = choosing.get(chatId) ?? new Set<number>()
    if (!plan || plan.status !== 'proposed') return
    if (back.size === 0) return approve(host, chatId)
    if (back.size >= plan.steps.length) throw new Error('Keep at least one step to approve, or cancel the plan.')
    const steps = plan.steps.map((step, i): PlanStep =>
      back.has(i) ? { ...step, status: 'skipped', note: note ? `Sent back: ${note}` : 'Sent back' } : step,
    )
    plans.write({ ...plan, steps, status: 'approved', approvedAt: host.now().toISOString() })
    choosing.delete(chatId)
    editing.delete(chatId)
    host.setToggle(chatId, TOGGLE, false)
    host.endWait(chatId)
    host.refresh(chatId)
    const numbers = (keep: boolean) => plan.steps.flatMap((_, i) => (back.has(i) === !keep ? [i + 1] : []))
    try {
      host.continue(chatId, partlyApprovedText(promptOf(host, 'partly-approved-message'), numbers(true), numbers(false), note))
    } catch {
      host.note(chatId, 'Plan partly approved. The next turn carries out the approved steps.', { panel: TAB })
    }
  }

  const cancel = (host: ExtensionHost, chatId: string) => {
    const plans = store(host, chatId)
    const plan = plans.read()
    if (plan?.status === 'proposed') plans.write({ ...plan, status: 'cancelled' })
    // What carries the planned message on is free again, unless the user wrote a newer one, whose own mode counts.
    if (!wroteBack.has(chatId) || handedIn.has(chatId)) host.setToggle(chatId, TOGGLE, false, { lastMessage: true })
    editing.delete(chatId)
    choosing.delete(chatId)
    host.endWait(chatId)
    host.refresh(chatId)
  }

  // The tab (where 'tab') or the popup. Both show the edit and Choose steps forms while one is open, as the plan's card
  // in the chat does; otherwise the tab is one row that opens the popup, plus Approve while the plan waits.
  const view = (chat: ChatDetail, { host, values }: ExtensionContext, where: 'tab' | 'popup'): ExtensionView => {
    const owner = ownerOf(host, chat)
    const plans = store(host, owner)
    const plan = plans.read()
    if (!plan && plans.damaged()) return { type: 'empty', title: 'Plan couldn’t be read', text: DAMAGED_TEXT }
    if (!plan) {
      // The message box's + is the one switch for a mode: this points to it instead of being a second one.
      const how = chat.worker
        ? 'The chat that started this subagent has no plan.'
        : host.toggled(chat.id, TOGGLE)
          ? 'Plan first is on: ask for a change to get one.'
          : 'Pick Plan first in the message box’s + menu, then ask for a change.'
      // The tab says so in one line, with how to get one on hover; the popup has the room to say both.
      return where === 'tab'
        ? { type: 'text', text: 'No plan yet', tone: 'muted', small: true, hint: how }
        : { type: 'empty', title: 'No plan yet', text: how }
    }
    const back = choosing.get(owner)
    if (back && plan.status === 'proposed' && !chat.worker) {
      const kept = plan.steps.length - back.size
      return {
        type: 'stack',
        children: [
          { type: 'heading', text: 'Choose steps' },
          { type: 'text', text: 'Turn a step off to send it back. The agent does only the approved ones.', tone: 'muted', small: true },
          // Each step's switch says whether it's approved and is the one thing that changes it, reached with Tab and
          // flipped with Space; its hint says what flipping it does. Only a step sent back gets a word too, as the
          // exception: an "Approved" beside every on switch only repeated it (and crowded a narrow row).
          stepRows(plan.steps.map(({ text }, i) => ({ text, ...(back.has(i) && { note: 'Sent back' }) })), (i) => [
            {
              type: 'button',
              label: `Approve step ${i + 1}`,
              action: { name: 'toggleStep', value: i },
              switch: true,
              pressed: !back.has(i),
              hint: back.has(i) ? 'Turn on to approve it again' : 'Turn off to send it back',
            },
          ]),
          {
            type: 'form',
            key: `choose-${plan.createdAt}`,
            fields: [
              {
                name: 'note',
                label: 'Note on the steps you send back',
                rows: 3,
                placeholder: 'Such as: skip the migration, we’ll do it by hand',
              },
            ],
            submit: {
              label: back.size ? `Approve ${kept} of ${plan.steps.length}` : 'Approve all',
              action: 'approveSome',
            },
            cancel: { label: 'Back', action: { name: 'stopChoosing' } },
          },
        ],
      }
    }
    if (editing.has(owner) && !chat.worker) {
      return {
        type: 'stack',
        children: [
          { type: 'heading', text: 'Edit plan' },
          ...(plan.status === 'proposed'
            ? [{ type: 'text' as const, text: 'Saving keeps the plan waiting for you to approve it.', tone: 'muted' as const, small: true }]
            : []),
          {
            type: 'form',
            key: `plan-${plan.createdAt}`,
            fields: [
              { name: 'goal', label: 'Goal', value: plan.goal, rows: 2 },
              { name: 'steps', label: 'Steps, one per line', value: plan.steps.map((s) => s.text).join('\n'), rows: 8 },
              { name: 'files', label: 'Files, one per line', value: plan.files.join('\n'), rows: 4, mono: true },
              { name: 'risks', label: 'Risks, one per line', value: plan.risks.join('\n'), rows: 3 },
              {
                name: 'tests',
                label: 'How it will be tested',
                value: plan.tests,
                rows: 3,
                // Only while it's empty: under a filled field it read like an error. Emptied while typing, Save says why.
                ...(values.requireTests !== false && !plan.tests.trim() && { hint: 'Required' }),
              },
            ],
            submit: { label: 'Save', action: 'save' },
            cancel: {
              label: 'Back',
              action: { name: 'stopEditing' },
              confirm: { text: 'Discard your changes?', body: 'The plan stays as it was.', ok: 'Discard', danger: true },
            },
          },
        ],
      }
    }
    const title = titleOf(plan.goal)
    if (where === 'tab') {
      const waits = plan.status === 'proposed' && !chat.worker
      return {
        type: 'stack',
        children: [
          {
            type: 'list',
            label: 'Plan',
            items: [
              {
                key: plan.createdAt,
                label: title,
                wrap: true,
                badges: [PLAN_BADGES(plan)],
                detail: shortProgress(plan),
                action: { name: 'open' },
                popup: POPUP,
                hint: 'Open the plan: its goal, steps, files, risks and tests',
              },
            ],
          },
          ...(waits
            ? [
                {
                  type: 'row' as const,
                  children: [
                    { type: 'button' as const, label: 'Approve', variant: 'primary' as const, action: { name: 'approve' }, hint: 'Start the work with this plan' },
                  ],
                },
              ]
            : []),
        ],
      }
    }
    const header: ExtensionView = {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'badge', ...PLAN_BADGES(plan) },
        { type: 'text', text: progressText(plan), tone: 'muted', small: true },
        ...(chat.worker
          ? []
          : [
              {
                type: 'menu' as const,
                label: 'More for this plan',
                items: [
                  ...(plan.status === 'proposed'
                    ? [
                        {
                          label: 'Cancel plan',
                          action: { name: 'cancel' },
                          danger: true,
                          confirm: CANCEL_CONFIRM,
                        },
                      ]
                    : [{ label: 'Edit plan', action: { name: 'edit' } }]),
                  {
                    label: 'Clear plan',
                    action: { name: 'clear' },
                    danger: true,
                    confirm: { text: 'Clear this plan?', body: 'The plan and its ticks are removed from this chat.', ok: 'Clear', danger: true },
                  },
                ],
              },
            ]),
      ],
    }
    const steps = stepsView(plan)
    const details = detailsView(plan)
    // The bar's choices, with Cancel plan in the ⋯ menu.
    const approveButton: ExtensionView[] =
      plan.status === 'proposed' && !chat.worker
        ? [
            {
              type: 'row',
              children: [
                { type: 'button', label: 'Approve', variant: 'primary', action: { name: 'approve' }, hint: 'Start the work with this plan' },
                { type: 'button', label: 'Edit', action: { name: 'edit' }, hint: 'It waits until you approve it' },
                {
                  type: 'button',
                  label: 'Choose steps',
                  action: { name: 'choose' },
                  hint: 'Send some back with a note',
                },
              ],
            },
          ]
        : []
    return {
      type: 'stack',
      children: [
        header,
        goalView(plan),
        ...approveButton,
        steps,
        ...details,
      ],
    }
  }

  // The plan's card in the chat, for the plan handed in at `key`. While it waits: the plan in full with its choices
  // under it, or the edit or Choose steps form in its place while one is open. After: its status and progress, with
  // its steps when there are few, and the popup for the rest. A plan handed in again, or cleared, leaves a line.
  const cardView = (chat: ChatDetail, key: string, context: ExtensionContext): ExtensionView => {
    const plans = store(context.host, chat.id)
    const plan = plans.read()
    if (!plan) return { type: 'text', text: plans.damaged() ? DAMAGED_TEXT : 'This plan was cleared.', tone: 'muted', small: true }
    if (plan.createdAt !== key) return { type: 'text', text: 'A newer plan replaced this one.', tone: 'muted', small: true }
    const waits = plan.status === 'proposed'
    if (waits && (editing.has(chat.id) || choosing.has(chat.id))) return view(chat, context, 'popup')
    const header: ExtensionView = {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'badge', ...PLAN_BADGES(plan) },
        { type: 'text', text: progressText(plan), tone: 'muted', small: true },
      ],
    }
    if (waits) return { type: 'stack', children: [header, goalView(plan), stepsView(plan), ...detailsView(plan, true), choices()] }
    const open: ExtensionView = {
      type: 'button',
      label: 'Open plan',
      variant: 'ghost',
      action: { name: 'open' },
      popup: POPUP,
      hint: 'Its goal, steps, files, risks and tests',
    }
    return {
      type: 'stack',
      children: [
        header,
        goalView(plan, 120),
        ...(plan.status === 'approved' && plan.steps.length <= CARD_STEPS ? [stepsView(plan)] : []),
        { type: 'row', children: [open] },
      ],
    }
  }

  // The plan last read for a search, until that search is done (the card's searchText).
  let searched: { id: string; plan: Plan | undefined } | undefined

  // The popup, as every library popup: a side list (All › this space, one row per chat that has a plan; a chat keeps
  // one plan, so there's no history) and the picked plan beside it. Per viewer: where the list is and which plan shows.
  const browsing = new Map<string, { place: 'all' | 'space'; picked?: string }>()
  const browseOf = (chatId: string) => {
    let state = browsing.get(chatId)
    if (!state) browsing.set(chatId, (state = { place: 'space' }))
    return state
  }
  const STATUS_ORDER = (plan: Plan) =>
    plan.status === 'proposed' ? 0 : plan.status === 'approved' && doneCount(plan) < plan.steps.length ? 1 : plan.status === 'approved' ? 2 : 3
  const planRow = (host: ExtensionHost, owner: ChatDetail, plan: Plan, picked: string, own: string): ExtensionListItem => ({
    key: owner.id,
    label: titleOf(plan.goal),
    detail: [owner.id === own ? 'This space' : owner.name, shortProgress(plan)].filter(Boolean).join(' · '),
    badges: [PLAN_BADGES(plan)],
    selected: owner.id === picked,
    action: { name: 'pickPlan', value: owner.id },
    hint: `Show ${owner.id === own ? 'this space' : owner.name}’s plan`,
  })
  const popupView = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const { host } = context
    const own = ownerOf(host, chat)
    const state = browseOf(chat.id)
    const owners = host
      .chats()
      .filter((c) => c.keepsContext && !c.worker && !c.archived)
      .flatMap((c) => {
        const plan = store(host, c.id).read()
        return plan ? [{ owner: c, plan }] : []
      })
      // This space first, then waiting, running, done, cancelled.
      .sort((a, b) => Number(b.owner.id === own) - Number(a.owner.id === own) || STATUS_ORDER(a.plan) - STATUS_ORDER(b.plan))
    const listed = state.place === 'all' ? owners : owners.filter((o) => o.owner.id === own)
    const picked = state.picked && owners.some((o) => o.owner.id === state.picked) ? state.picked : own
    const ownName = host.chat(own)?.name ?? 'This space'
    const up: ExtensionAction = { name: 'place', value: 'all' }
    const side: ExtensionView = {
      type: 'stack',
      gap: 'normal',
      children: [
        {
          type: 'breadcrumb',
          label: 'Plans',
          items:
            state.place === 'all'
              ? [{ label: 'All' }]
              : [{ label: 'All', action: up, hint: 'Every space’s plan' }, { label: ownName }],
          ...(state.place !== 'all' && { up }),
        },
        { type: 'list', label: 'Plans', items: listed.map(({ owner, plan }) => planRow(host, owner, plan, picked, own)) },
      ],
    }
    const pickedChat = picked === own ? chat : host.chat(picked)
    const main = pickedChat ? view(pickedChat, context, 'popup') : { type: 'empty' as const, text: 'That plan is gone.' }
    return { type: 'split', side, main, open: picked !== own }
  }
  // The side list's own actions; the rest act on the plan that shows, whichever chat it's in.
  const popupAction: NonNullable<ExtensionPanel['onAction']> = (action, chat, context) => {
    const state = browseOf(chat.id)
    if (action.name === 'place') {
      state.place = action.value === 'all' ? 'all' : 'space'
      if (state.place === 'space') delete state.picked
      return context.host.refresh(chat.id)
    }
    if (action.name === 'pickPlan') {
      state.picked = String(action.value)
      return context.host.refresh(chat.id)
    }
    const target = state.picked && state.picked !== ownerOf(context.host, chat) ? context.host.chat(state.picked) : undefined
    const done = onAction(action, target ?? chat, context)
    if (target) context.host.refresh(chat.id)
    return done
  }

  const onAction: NonNullable<ExtensionPanel['onAction']> = (action, chat, { host, values }) => {
    if (chat.worker) return
    const owner = chat.id
    if (action.name === 'approve') return approve(host, owner)
    if (action.name === 'cancel') return cancel(host, owner)
    if (action.name === 'edit') {
      editing.add(owner)
      choosing.delete(owner)
      return host.refresh(owner)
    }
    if (action.name === 'choose') {
      choosing.set(owner, new Set())
      editing.delete(owner)
      return host.refresh(owner)
    }
    if (action.name === 'toggleStep') {
      const back = choosing.get(owner)
      const i = Number(action.value)
      if (!back || !Number.isInteger(i)) return
      if (back.has(i)) back.delete(i)
      else back.add(i)
      return host.refresh(owner)
    }
    if (action.name === 'stopChoosing') {
      choosing.delete(owner)
      return host.refresh(owner)
    }
    if (action.name === 'approveSome') {
      const value = (action.value ?? {}) as Record<string, unknown>
      return approveSome(host, owner, typeof value.note === 'string' ? value.note.trim() : '')
    }
    if (action.name === 'stopEditing') {
      editing.delete(owner)
      return host.refresh(owner)
    }
    if (action.name === 'clear') {
      store(host, owner).remove()
      editing.delete(owner)
      choosing.delete(owner)
      host.endWait(owner)
      return host.refresh(owner)
    }
    if (action.name === 'save') {
      const plans = store(host, owner)
      const before = plans.read()
      if (!before) return
      const value = (action.value ?? {}) as Record<string, unknown>
      const next = planFrom(value, { requireTests: values.requireTests !== false, now: host.now(), before })
      if ('error' in next) throw Object.assign(new Error(next.error), { field: next.field })
      plans.write(next)
      editing.delete(owner)
      return host.refresh(owner)
    }
  }

  const extension: Extension = {
    id: 'plan',
    name: 'Plan',
    summary: 'Agree on a plan before the agent builds',
    docs: 'https://kothar.sh/docs/extensions/plan/',
    description:
      'Plan first, then build, on every engine. Pick Plan first in the message box’s + menu: the agent can only read ' +
      'while it works out a plan, then you approve, edit or cancel it, and the Plan tab ticks off its steps as the ' +
      'work goes on.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch.
    alwaysOn: true,
    // Engines' own plan modes (Claude Code's EnterPlanMode and ExitPlanMode) work out of Kothar's sight; Plan first is
    // Kothar's, on every engine.
    replaces: ['plan-mode'],
    // Its own model list in Settings → Models, which turns run on while Plan first works out a plan (turnOptions).
    // The id predates declared roles: users' saved Planning lists are under it.
    modelRoles: [{ id: 'planning', label: 'Planning', description: 'Turns that work out a plan, and subagents started to plan.' }],
    prompts: PROMPTS,
    settings: [
      {
        key: 'showToggle',
        label: 'Show Plan first mode',
        description: 'Plan first in the message box’s + menu. Agents can still read and update a plan without it.',
        type: 'boolean',
        default: true,
      },
      {
        key: 'requireTests',
        label: 'Require tests step',
        description: 'Turn away plans that don’t say how the change will be tested.',
        type: 'boolean',
        default: true,
        advanced: true,
      },
    ],
    composerToggles: [
      {
        id: TOGGLE,
        label: 'Plan first',
        icon: 'checklist',
        hint: 'The agent reads, then proposes a plan',
        activeHint: 'Your next message: read only until you approve a plan',
        shown: (chat, { values }) => values.showToggle !== false && isUsersChat(chat),
      },
    ],

    turnOptions(chat, { host }): TurnOptions | undefined {
      // A worker of a planning message is read only too, started or carried on.
      if (!planOn(host, chat)) return undefined
      return { readOnly: true, reason: promptOf(host, 'read-only-reason'), role: 'planning' }
    },

    instructions({ chat, tools }, { host }) {
      const owner = ownerOf(host, chat)
      if (planOn(host, chat)) {
        if (chat.worker) return promptOf(host, 'planning-worker')
        const text = promptOf(host, 'planning')
        return tools ? text : text.replace(SUBMIT_WORDS, '')
      }
      const plan = store(host, owner).read()
      if (!plan || plan.status !== 'approved' || doneCount(plan) === plan.steps.length) return undefined
      const how = tools ? promptOf(host, 'steps') : ''
      return `${promptOf(host, chat.worker ? 'approved-worker' : 'approved')}\n${how}\n\n${planMarkdown(plan)}`
    },

    tools: [
      {
        name: 'submit_plan',
        description:
          'Hand in your plan for the user to approve, while Plan first is on. Structured: goal, files you will touch, ' +
          'ordered steps, risks, and how you will test the change. The user approves, edits or cancels it; on approval ' +
          'the work starts with your usual permissions. Call it once per plan; calling it again replaces the plan.',
        inputSchema: {
          type: 'object',
          properties: {
            goal: { type: 'string', description: 'What the change is for, in one or two sentences.' },
            files: { type: 'array', items: { type: 'string' }, description: 'Paths you expect to create or change.' },
            steps: { type: 'array', items: { type: 'string' }, description: 'Ordered steps, each one short and checkable.' },
            risks: { type: 'array', items: { type: 'string' }, description: 'What could go wrong, and anything you’re unsure of.' },
            tests: { type: 'string', description: 'How you will test it: tests to add or run, and anything to check by hand.' },
          },
          required: ['goal', 'steps', 'tests'],
        },
        offered: (caller) => !caller.worker,
        run(input, { caller, values, host }) {
          if (!planOn(host, caller)) {
            throw new Error('Plan first is off in this chat, so there is nothing to hand a plan in to. Carry on with the work.')
          }
          const plans = store(host, caller.id)
          const plan = planFrom(input, { requireTests: values.requireTests !== false, now: host.now() })
          if ('error' in plan) throw new Error(plan.error)
          plans.write(plan)
          editing.delete(caller.id)
          handedIn.add(caller.id)
          choosing.delete(caller.id)
          host.refresh(caller.id)
          // The plan in full in the chat, with its choices under it once the turn ends.
          host.note(caller.id, `Plan: ${titleOf(plan.goal)}`, { view: { id: CARD, key: plan.createdAt } })
          return `Plan handed in (${plan.steps.length} steps). The user will approve, edit or cancel it once your turn ends. End your turn now with a short summary.`
        },
      },
      {
        name: 'update_plan_step',
        description:
          'Tick a step of the approved plan off: done or skipped, with a short note (what changed, or why it was ' +
          'skipped). todo un-ticks it. Steps are numbered from 1, as read_plan shows them.',
        inputSchema: {
          type: 'object',
          properties: {
            step: { type: 'integer', minimum: 1 },
            status: { type: 'string', enum: ['done', 'skipped', 'todo'] },
            note: { type: 'string' },
          },
          required: ['step', 'status'],
        },
        offered: () => true,
        run(input, { caller, host }) {
          const owner = ownerOf(host, caller)
          const plans = store(host, owner)
          const plan = plans.read()
          if (!plan) throw new Error('This chat has no plan.')
          if (plan.status !== 'approved') throw new Error('The plan isn’t approved yet, so there are no steps to tick.')
          const index = Number(input.step) - 1
          const step = plan.steps[index]
          if (!Number.isInteger(index) || !step) throw new Error(`No step ${String(input.step)}: the plan has ${plan.steps.length}.`)
          const status = input.status as StepStatus
          if (!STATUSES.includes(status)) throw new Error('status is done, skipped or todo.')
          const note = isText(input.note) && input.note.trim() ? input.note.trim().slice(0, 500) : undefined
          plan.steps[index] = { text: step.text, status, ...(note && { note }) }
          plans.write(plan)
          host.refresh(owner)
          if (caller.id !== owner) host.refresh(caller.id)
          return `Step ${index + 1} ${status}. ${progressOf(plan)} steps done or skipped.`
        },
      },
      {
        name: 'read_plan',
        description:
          'The chat’s plan as it stands: goal, files, numbered steps with which are done or skipped, risks and tests. ' +
          'For a subagent, its lead’s plan.',
        inputSchema: { type: 'object', properties: {} },
        offered: () => true,
        run(_input, { caller, host }) {
          const plan = store(host, ownerOf(host, caller)).read()
          return plan ? planMarkdown(plan) : 'This chat has no plan.'
        },
      },
    ],

    panels: [
      {
        id: TAB,
        title: 'Plan',
        icon: 'checklist',
        shown: (chat) => chat.keepsContext,
        // No tab until there's a plan; a damaged one counts, as the tab is where that's said.
        empty(chat, { host }) {
          const plans = store(host, ownerOf(host, chat))
          return !plans.read() && !plans.damaged()
        },
        render: (chat, context) => view(chat, context, 'tab'),
        onAction,
      },
      {
        id: POPUP,
        title: 'Plan',
        icon: 'checklist',
        placement: 'popup',
        shown: (chat) => chat.keepsContext,
        render: (chat, context) => popupView(chat, context),
        onAction: popupAction,
        // Opened from its tab or keys: back at this space's plan.
        onOpen: (chat) => void browsing.delete(chat.id),
      },
    ],

    onTurnCompleted(turn, { host }) {
      const chatId = turn.chat.id
      const answered = wroteBack.delete(chatId)
      if (!handedIn.delete(chatId) && !answered) return
      const plan = store(host, chatId).read()
      if (!plan || plan.status !== 'proposed' || turn.errorKind === 'interrupted') return
      // Synchronously, so the chat is held after its turn until the user answers.
      showWait(host, chatId)
    },

    onWaitAction(chat, answer, { host }) {
      if ('message' in answer) {
        // The user wrote back instead: their message goes to the agent, which can hand in a revised plan, or only
        // answer, in which case the plan waits again once that turn ends (onTurnCompleted).
        wroteBack.add(chat.id)
        host.endWait(chat.id)
        return
      }
      // Approve from the Inbox: the same approve as the plan's card.
      if (answer.button === APPROVE_FROM_INBOX.id) return approve(host, chat.id)
      if (answer.button !== SHOW_PLAN.id) return
      // The bar's one button: to the plan's card, where its choices are.
      const plan = store(host, chat.id).read()
      const entry = plan && cardEntry(host, chat.id, plan.createdAt)
      try {
        host.openChat(chat.id, entry === undefined ? undefined : { entry })
      } catch {
        // The user can't see the chat (gone): nothing to show.
      }
    },
        waiting(key, chat, { host }) {
          const plan = store(host, chat.id).read()
          return plan?.createdAt === key && plan.status === 'proposed'
        },

    noteViews: [
      {
        id: CARD,
        render: (key, chat, context) => cardView(chat, key, context),
        // The plan as it stands, edits included; a card whose plan was cleared or replaced shows none of it, so has none.
        // One search asks for every card of a chat in turn, so its plan.json is read once for them all.
        searchText(key, chat, context) {
          if (searched?.id !== chat.id) {
            searched = { id: chat.id, plan: store(context.host, chat.id).read() }
            queueMicrotask(() => (searched = undefined))
          }
          const { plan } = searched
          return plan?.createdAt === key ? [plan.goal, ...plan.steps.map((step, i) => `${i + 1}. ${step.text}`)].join('\n') : undefined
        },
        onAction(action, key, chat, context) {
          const plan = store(context.host, chat.id).read()
          // A card for a plan that's gone or was handed in again has no choices left.
          if (!plan || plan.createdAt !== key) return
          // Open plan: the popup shows this space's plan.
          if (action.name === 'open') return void browsing.delete(chat.id)
          return onAction(action, chat, context)
        },
      },
    ],

    // A plan's wait is kept through a restart (showWait's keep), so the Inbox and the sidebar say it waits. If its
    // plan.json no longer holds a waiting plan (damaged, removed, or no longer proposed), that wait ends here, so they
    // agree with the plan's card.
    onStart({ host }) {
      for (const chat of host.chats()) {
        if (chat.status !== 'waiting' || !isUsersChat(chat)) continue
        if (store(host, chat.id).read()?.status !== 'proposed') host.endWait(chat.id)
      }
    },

    onChatRemoved(chat) {
      // Its chat storage (plan.json) went with the chat's folder; only memory is left to forget.
      handedIn.delete(chat.id)
      wroteBack.delete(chat.id)
      editing.delete(chat.id)
      choosing.delete(chat.id)
    },

    onStop() {
      handedIn.clear()
      wroteBack.clear()
      editing.clear()
      choosing.clear()
    },
  }
  return extension
}

export default createPlanExtension()
