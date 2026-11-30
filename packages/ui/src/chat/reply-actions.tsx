import { createContext, useContext, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, Hint } from '../controls.tsx'
import { formatBinding } from '../shortcuts.ts'

// Fences whose code is a command to run in a shell.
const SHELL_LANGUAGES = new Set(['sh', 'bash', 'zsh', 'shell', 'console', 'shell-session'])
const PROMPT = /^\s*\$ /

/** What an agent's reply lets the user do: run its shell blocks, and tick its open tasks while it's the latest. */
export type ReplyActions = {
  run?: (command: string) => void
  // What the last Run of a command did, shown on its button for a moment.
  ran?: { command: string; outcome: ReplyOutcome }
  ticks?: { ticked: ReadonlySet<string>; toggle: (task: string) => void; send: (task?: string) => void }
}

/** What happened to a message Run or the ticks sent, in the words the control shows for a moment after. */
export type ReplyOutcome = 'Sent' | 'Steered' | 'Queued'

/** How long a control shows its outcome before it goes back. */
export const OUTCOME_MS = 2500

/** Marks Run buttons and open tasks, which the reply-actions key moves focus to. */
export const REPLY_ACTION = 'data-reply-action'

export const ReplyActionsContext = createContext<ReplyActions>({})
export const useReplyActions = () => useContext(ReplyActionsContext)

/** The command a shell block runs: a console transcript keeps only its `$ ` lines, without the prompt; else all of it. */
export function shellCommandOf(language: string | undefined, code: string): string | undefined {
  if (!language || !SHELL_LANGUAGES.has(language)) return undefined
  const lines = code.split('\n')
  const prompted = lines.filter((line) => PROMPT.test(line))
  const command = (prompted.length ? prompted.map((line) => line.replace(PROMPT, '')) : lines).join('\n').trim()
  return command || undefined
}

/** The message Run sends: the agent runs it with its own shell tool, so its approvals and Kothar's rules apply. */
export const runMessage = (command: string) => `Run this command:\n\n${command}`

type ReplyChat = { id: string; status: string; steers?: boolean }

// The core steers only into a turn that runs or waits; one that's stopping takes it as queued.
const steersNow = (chat: ReplyChat) => chat.steers === true && (chat.status === 'running' || chat.status === 'waiting')

/** What Run or a ticked reply sends: steered into a running turn, as the composer's Enter does, when the engine takes it. */
export const replyMessage = (chat: ReplyChat, text: string) => ({
  type: 'chat.send' as const,
  chatId: chat.id,
  text,
  ...(steersNow(chat) && { steer: true }),
})

/** What sending the chat a message now does: starts a turn, steers into the running one, or waits in its queue. */
export const replyOutcome = (chat: ReplyChat): ReplyOutcome => (chat.status === 'idle' ? 'Sent' : steersNow(chat) ? 'Steered' : 'Queued')

/** The newest reply's first Run button or open task in the open chat, for the reply-actions key. */
export function replyActionTarget(root: ParentNode = document): HTMLElement | undefined {
  const all = root.querySelectorAll<HTMLElement>(`[data-chat-pane] [${REPLY_ACTION}]`)
  const last = all[all.length - 1]
  const reply = last?.closest('[data-reply-actions]')
  return reply?.querySelector<HTMLElement>(`[${REPLY_ACTION}]`) ?? last
}

/** The key's action: focus on the newest reply's first Run button or open task, scrolled into view. */
export function goToReplyActions() {
  const target = replyActionTarget()
  if (!target) return
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  target.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  target.focus({ preventScroll: true })
}

/** ⌘↩ (Ctrl+Enter) on an open task sends the ticked tasks, with that one ticked if nothing is. */
export function onTaskKey(e: KeyboardEvent, task: string, send: (task?: string) => void) {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
  e.preventDefault()
  e.stopPropagation()
  send(task)
}

/** The message that answers a reply's task list with the tasks the user ticked, in the order they were ticked. */
export const tickedMessage = (tasks: readonly string[]) => `Go ahead with:\n\n${tasks.map((task) => `- ${task}`).join('\n')}`

type Props = {
  // Whether the user can send this chat a message now (connected, not archived).
  canSend: boolean
  // The reply is the chat's latest and its turn is over, so its open tasks are a question to the user.
  latest: boolean
  /** Sends the text and says what happened to it. */
  sendText: (text: string) => ReplyOutcome
  children: ReactNode
}

/** Gives an agent's reply Run on its shell blocks and, while it's the latest, tickable tasks with a reply button. */
export function ReplyActionsScope({ canSend, latest, sendText, children }: Props) {
  const [ticked, setTicked] = useState<string[]>([])
  const [ran, setRan] = useState<ReplyActions['ran']>()
  const [tickOutcome, setTickOutcome] = useState<ReplyOutcome>()
  useEffect(() => {
    if (!ran) return
    const timer = setTimeout(() => setRan(undefined), OUTCOME_MS)
    return () => clearTimeout(timer)
  }, [ran])
  useEffect(() => {
    if (!tickOutcome) return
    const timer = setTimeout(() => setTickOutcome(undefined), OUTCOME_MS)
    return () => clearTimeout(timer)
  }, [tickOutcome])
  const tickable = canSend && latest
  const actions = useMemo<ReplyActions>(() => {
    const sendTicked = (task?: string) => {
      const tasks = ticked.length || !task ? ticked : [task]
      if (!tasks.length) return
      setTickOutcome(sendText(tickedMessage(tasks)))
      setTicked([])
    }
    return {
      ...(canSend && { run: (command: string) => setRan({ command, outcome: sendText(runMessage(command)) }) }),
      ...(ran && { ran }),
      ...(tickable && {
        ticks: {
          ticked: new Set(ticked),
          toggle: (task: string) => setTicked((now) => (now.includes(task) ? now.filter((t) => t !== task) : [...now, task])),
          send: sendTicked,
        },
      }),
    }
  }, [canSend, tickable, ticked, ran, sendText])
  const count = tickable ? ticked.length : 0
  return (
    <ReplyActionsContext.Provider value={actions}>
      <div data-reply-actions className="contents">
        {children}
      </div>
      {count > 0 && (
        <div className="mt-8 flex w-full flex-wrap items-center gap-8">
          <Hint text={`${formatBinding('Mod+Enter')} on a task sends them too`}>
            <Button size="small" variant="primary" onClick={() => actions.ticks?.send()}>
              Reply with {count} ticked
            </Button>
          </Hint>
          <Button size="small" variant="ghost" onClick={() => setTicked([])}>
            Clear
          </Button>
        </div>
      )}
      {canSend && (
        <p role="status" className={count === 0 && tickOutcome ? 'mt-8 text-sm text-muted' : 'sr-only'} data-reply-outcome>
          {count === 0 ? tickOutcome : undefined}
        </p>
      )}
    </ReplyActionsContext.Provider>
  )
}
