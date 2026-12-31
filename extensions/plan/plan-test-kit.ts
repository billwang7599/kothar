import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'
import type { Extension, ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { createFakeAdapter, type FakeStep } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { ClientMessage, CoreMessage, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { CARD, PLAN_FILE, createPlanExtension, parsePlan } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

export const ask = (toolId: string, kind: 'edit' | 'shell', detail: { path?: string; command?: string }): FakeStep[] => {
  const call = { toolId, name: kind === 'edit' ? 'Edit' : 'Bash', kind, summary: detail.path ?? detail.command ?? '', input: detail }
  return [{ type: 'tool.started', ...call }, { type: 'permission', ...call, ...detail, output: 'ok' }]
}
// A turn that edits a file in the work folder, runs a command that writes, and one that only reads.
export const TRIES: FakeStep[] = [
  ...ask('e1', 'edit', { path: 'src/app.ts' }),
  ...ask('s1', 'shell', { command: 'npm install left-pad' }),
  ...ask('s2', 'shell', { command: 'git log --oneline' }),
  { type: 'text.completed', text: 'Done' },
]
export const REPLY: FakeStep[] = [{ type: 'text.completed', text: 'Done' }]

export const PLAN = {
  goal: 'Add a dark mode switch to Settings',
  files: ['src/settings.tsx', 'src/theme.ts'],
  steps: ['Add a theme setting', 'Draw the switch', 'Apply the theme on load'],
  risks: ['Flash of the light theme on start'],
  tests: 'Add a settings test; check by hand in both themes.',
}

export type Agent = (chatId: string, host: ExtensionHost) => Promise<unknown> | void

// Kothar on two fake engines (alpha; beta for the Planning list) with the Plan extension. Each session first runs
// `agent` (standing in for the agent's tool calls), then plays `steps`. Every session's options and prompt are kept.
// With `garage`, it starts again on that one, as Kothar does after a restart (`close` the first one before).
export async function start(options: { extensions?: Extension[]; steps?: FakeStep[]; garage?: string } = {}) {
  let host: ExtensionHost | undefined
  const helper: Extension = { id: 'helper', name: 'Helper', description: '', enabledByDefault: true }
  helper.onChatCreated = (_chat, context) => void (host = context.host)
  helper.onStart = (context) => void (host = context.host)
  const garage = options.garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-plan-')))
  const env = { KOTHAR_ENGINE: 'alpha', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const sessions: { engine: string; chatId: string; options: SessionOptions; prompt: string }[] = []
  const agents: Agent[] = []
  const early: (() => void)[] = []
  let opened: Awaited<ReturnType<typeof startCore>>['core'] | undefined
  let steps = options.steps ?? REPLY
  const engine = (id: string) => {
    const base = { ...createFakeAdapter(() => steps, 0), id }
    const adapter: typeof base = {
      ...base,
      start(machine, sessionOptions, emit) {
        const session = base.start(machine, sessionOptions, emit)
        // The chat a session belongs to: the one whose work folder it runs in, else the only running one.
        return {
          ...session,
          prompt: (text, images) => {
            const run = () => {
              const running = opened!.chats().filter((c) => c.status === 'running')
              const chatId = running.at(-1)?.id ?? ''
              sessions.push({ engine: id, chatId, options: sessionOptions, prompt: text })
              const agent = agents.shift()
              void Promise.resolve(agent?.(chatId, host!)).finally(() => session.prompt(text, images))
            }
            // What a restart carries on starts before startCore gives its core back.
            if (opened) run()
            else early.push(run)
          },
        }
      },
    }
    return adapter
  }
  const extension = createPlanExtension()
  const kothar = await startCore({
    env,
    adapters: [engine('alpha'), engine('beta')],
    extensions: [extension, helper, ...(options.extensions ?? [])],
    machine: sandboxingMachine,
    // These read the bare switch defaults, not a new install's Always ask.
    startProfile: null,
  })
  let closed = false
  // Quits as Kothar does: what a hold asked to keep stays on disk for the next start.
  const close = async () => {
    if (closed) return
    closed = true
    await kothar.close(true)
  }
  cleanups.push(close)
  if (!options.garage) cleanups.unshift(() => rmSync(garage, { recursive: true, force: true }))
  const { core } = kothar
  opened = core
  for (const run of early.splice(0)) run()
  const replies: CoreMessage[] = []
  const handle = (message: ClientMessage) => core.handle(message, (r) => replies.push(r))
  core.onMessage((m) => replies.push(m))
  handle({ type: 'engine.setEnabled', engine: 'beta', enabled: true })
  const create = (name: string) => {
    handle({ type: 'chat.create', name })
    return core.chats().findLast((c) => c.name === name)!.id
  }
  const chatOf = (id: string) => core.chats().find((c) => c.id === id)!
  const settled = (id: string) => until(() => chatOf(id)?.status === 'idle' && !chatOf(id)!.queue.length)
  const waiting = (id: string) => until(() => chatOf(id)?.status === 'waiting' && (chatOf(id)!.waits?.length ?? 0) > 0)
  const send = (id: string, text = 'Add dark mode', agent?: Agent) => {
    if (agent) agents.push(agent)
    handle({ type: 'chat.send', chatId: id, text })
  }
  const flip = (id: string, on: boolean) => handle({ type: 'extension.toggle', chatId: id, extension: 'plan', toggle: 'plan', on })
  const toggles = (id: string) => {
    handle({ type: 'context.get', chatId: id })
    const found = replies.findLast((m) => m.type === 'chat.extensions' && m.chatId === id)
    return found?.type === 'chat.extensions' ? (found.toggles ?? []) : undefined
  }
  const isOn = (id: string) => toggles(id)?.find((t) => t.extension === 'plan')?.on
  // The bar's own button (Show plan).
  const answerBar = (id: string, button: string) => handle({ type: 'extension.wait.answer', chatId: id, extension: 'plan', button } as ClientMessage)
  // The plan's card in the chat: its key, its note's place in the log, how it draws, and a click on one of its
  // buttons (approve, edit, choose, cancel), as the user answers a waiting plan.
  const cardKey = (id: string) => {
    const notes = chatOf(id).entries.flatMap((e) => (e.type === 'extension.note' && e.view?.id === CARD ? [e.view.key] : []))
    return notes.at(-1)
  }
  const drawnCard = async (id: string, key = cardKey(id)) => {
    const before = replies.length
    await handle({ type: 'extension.noteView.get', chatId: id, extension: 'plan', noteView: CARD, key: key ?? '' } as ClientMessage)
    const found = replies.slice(before).findLast((m) => m.type === 'extension.noteView' && m.chatId === id)
    return found?.type === 'extension.noteView' ? found : undefined
  }
  const card = async (id: string, key?: string): Promise<ExtensionView | undefined> => (await drawnCard(id, key))?.view
  const cardWaits = async (id: string, key?: string) => (await drawnCard(id, key))?.waiting === true
  const cardAction = (id: string, action: { name: string; value?: unknown }, key = cardKey(id)) =>
    handle({ type: 'extension.noteView.action', chatId: id, extension: 'plan', noteView: CARD, key: key ?? '', action } as ClientMessage)
  const answer = (id: string, button: string) => cardAction(id, { name: button })
  // The Plan tab's view, or with 'plan-view' the popup's.
  const panel = async (id: string, which = 'plan'): Promise<ExtensionView | undefined> => {
    const before = replies.length
    await handle({ type: 'extension.panel.get', chatId: id, extension: 'plan', panel: which })
    await until(() => replies.slice(before).some((m) => m.type === 'extension.panel' && m.chatId === id))
    const found = replies.slice(before).findLast((m) => m.type === 'extension.panel' && m.chatId === id && m.panel === which)
    return found?.type === 'extension.panel' ? found.view : undefined
  }
  const panelAction = (id: string, action: { name: string; value?: unknown }, panel = 'plan') =>
    handle({ type: 'extension.panel.action', chatId: id, extension: 'plan', panel, action } as ClientMessage)
  const resolved = (id: string) => chatOf(id).entries.flatMap((e) => (e.type === 'permission.resolved' ? [e.allow] : []))
  const stored = (id: string) => parsePlan(host!.chatStorage(id).read(PLAN_FILE))
  const submit = (input: Record<string, unknown> = PLAN): Agent => (chatId, h) => h.callTool(chatId, 'submit_plan', input)
  return {
    core, garage, close, handle, create, chatOf, settled, waiting, send, flip, toggles, isOn, answer, answerBar, card, cardWaits, cardKey, cardAction,
    panel, panelAction, replies,
    resolved, stored, submit, sessions, extension, host: () => host!,
    // An agent for the next session the test doesn't send itself (an approval's continuation, a worker's turn).
    queueAgent: (agent: Agent) => void agents.push(agent),
    setSteps: (next: FakeStep[]) => void (steps = next),
  }
}

// Every piece of text in a view, in order, for checking what a panel shows.
export const textOf = (view: unknown): string =>
  typeof view === 'string' ? view : Array.isArray(view) ? view.map(textOf).join(' ') : view && typeof view === 'object' ? Object.values(view).map(textOf).join(' ') : ''


// Every button's label in a view, in order.
export const buttonsOf = (view: unknown): string[] =>
  Array.isArray(view)
    ? view.flatMap(buttonsOf)
    : view && typeof view === 'object'
      ? (view as { type?: string }).type === 'button'
        ? [(view as { label: string }).label]
        : Object.values(view).flatMap(buttonsOf)
      : []

/** A plan's steps as a view draws them, in order: each one's Markdown, its status word, and its switch in Choose steps. */
export type StepRow = { text: string; badges: string[]; button?: { label: string; action: { name: string; value?: unknown }; switch?: boolean; pressed?: boolean; hint?: string } }
export const stepsOf = (view: unknown): StepRow[] => {
  if (Array.isArray(view)) return view.flatMap(stepsOf)
  if (!view || typeof view !== 'object') return []
  const node = view as ExtensionView
  if (node.type !== 'row' || node.children[0]?.type !== 'markdown') return Object.values(view).flatMap(stepsOf)
  const [step, ...end] = node.children
  const button = end.find((child) => child.type === 'button')
  return [{ text: step.text, badges: end.flatMap((child) => (child.type === 'badge' ? [child.text] : [])), ...(button && { button }) }]
}
