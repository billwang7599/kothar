import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { Button } from '../controls.tsx'

// Fences whose code is a command to run in a shell.
const SHELL_LANGUAGES = new Set(['sh', 'bash', 'zsh', 'shell', 'console', 'shell-session'])
const PROMPT = /^\s*\$ /

/** What an agent's reply lets the user do: run its shell blocks, and tick its open tasks while it's the latest. */
export type ReplyActions = {
  run?: (command: string) => void
  ticks?: { ticked: ReadonlySet<string>; toggle: (task: string) => void }
}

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

/** What Run or a ticked reply sends: steered into a running turn, as the composer's Enter does, when the engine takes it. */
export const replyMessage = (chat: { id: string; status: string; steers?: boolean }, text: string) => ({
  type: 'chat.send' as const,
  chatId: chat.id,
  text,
  ...(chat.steers === true && chat.status !== 'idle' && { steer: true }),
})

/** The message that answers a reply's task list with the tasks the user ticked, in the order they were ticked. */
export const tickedMessage = (tasks: readonly string[]) => `Go ahead with:\n\n${tasks.map((task) => `- ${task}`).join('\n')}`

type Props = {
  // Whether the user can send this chat a message now (connected, not archived).
  canSend: boolean
  // The reply is the chat's latest and its turn is over, so its open tasks are a question to the user.
  latest: boolean
  sendText: (text: string) => void
  children: ReactNode
}

/** Gives an agent's reply Run on its shell blocks and, while it's the latest, tickable tasks with a reply button. */
export function ReplyActionsScope({ canSend, latest, sendText, children }: Props) {
  const [ticked, setTicked] = useState<string[]>([])
  const tickable = canSend && latest
  const actions = useMemo<ReplyActions>(
    () => ({
      ...(canSend && { run: (command: string) => sendText(runMessage(command)) }),
      ...(tickable && {
        ticks: {
          ticked: new Set(ticked),
          toggle: (task: string) => setTicked((now) => (now.includes(task) ? now.filter((t) => t !== task) : [...now, task])),
        },
      }),
    }),
    [canSend, tickable, ticked, sendText],
  )
  const count = tickable ? ticked.length : 0
  return (
    <ReplyActionsContext.Provider value={actions}>
      {children}
      {count > 0 && (
        <div className="mt-8 flex w-full flex-wrap items-center gap-8">
          <Button
            size="small"
            variant="primary"
            onClick={() => {
              sendText(tickedMessage(ticked))
              setTicked([])
            }}
          >
            Reply with {count} ticked
          </Button>
          <Button size="small" variant="ghost" onClick={() => setTicked([])}>
            Clear
          </Button>
        </div>
      )}
    </ReplyActionsContext.Provider>
  )
}
