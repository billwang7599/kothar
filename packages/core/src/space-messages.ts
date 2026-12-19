// Messages between spaces (Settings → Permissions → Spaces can see each other). A space's agent sends one with
// send_message; it lands in the other space as a worker.report entry with `space`, drawn as "From <space>", never as the
// user's words, and wakes it as a subagent's report wakes its lead. When the turn it started ends, that turn's final
// reply goes back to the sender the same way, with `space.reply`. Each message counts a hop; a chain stops at
// MAX_SPACE_HOPS, so two spaces can't keep waking each other.
import { MAX_SPACE_HOPS, type ChatEntry } from './shared.ts'

export { MAX_SPACE_HOPS }

type Report = Extract<ChatEntry, { type: 'worker.report' }>

// What started a turn: its message and the reports logged with it (one `at`), as retry reads them.
const isInput = (e: ChatEntry) => (e.type === 'user.message' && !e.midTurn) || (e.type === 'worker.report' && !e.quiet)

/** The latest turn's input entries, and where they end in the log. */
function latestInputs(entries: readonly ChatEntry[]): { inputs: ChatEntry[]; end: number } {
  const end = entries.findLastIndex(isInput)
  if (end < 0) return { inputs: [], end }
  const at = entries[end]!.at
  let start = end
  while (start > 0 && isInput(entries[start - 1]!) && entries[start - 1]!.at === at) start--
  return { inputs: entries.slice(start, end + 1), end }
}

const spaceReports = (inputs: ChatEntry[]) => inputs.filter((e): e is Report & { space: NonNullable<Report['space']> } => e.type === 'worker.report' && e.space !== undefined)

/** How many hops led to the chat's latest turn: the most its space messages and replies carry, 0 for none. */
export function turnHops(entries: readonly ChatEntry[]): number {
  return Math.max(0, ...spaceReports(latestInputs(entries).inputs).map((e) => e.space.hops))
}

/**
 * The spaces whose messages started the latest turn, each once, with the hops its reply carries back, and that turn's
 * final reply. Replies started no question of their own, so they're left out.
 */
export function repliesOwed(entries: readonly ChatEntry[]): { to: { chatId: string; hops: number }[]; text: string } {
  const { inputs, end } = latestInputs(entries)
  const to = new Map<string, number>()
  for (const e of spaceReports(inputs)) {
    if (!e.space.reply) to.set(e.chatId, Math.max(to.get(e.chatId) ?? 0, e.space.hops))
  }
  const reply = entries.slice(end + 1).findLast((e) => e.type === 'text.completed')
  return { to: [...to].map(([chatId, hops]) => ({ chatId, hops })), text: reply?.type === 'text.completed' ? reply.text : '' }
}

/** What send_message says when a chain is at the cap. */
export const hopCapText = (name: string) =>
  `Not sent to "${name}": this chain of messages between spaces has already gone ${MAX_SPACE_HOPS} hops, which is as ` +
  'far as Kothar lets spaces wake each other. Finish with what you have and tell the user; they can send it on.'

type Chat = { info: { id: string; name: string; worker?: boolean }; entries: ChatEntry[]; status: string }
type Queued = { text: string; report: { chatId: string; name: string; error?: string; space: { hops: number; reply?: true } } }

export type SpaceMessagesDeps<C extends Chat> = {
  // Settings → Permissions → Spaces can see each other.
  on: () => boolean
  // A chat the user can see, by id.
  chat: (chatId: string) => C | undefined
  // As a subagent's report is queued for its lead: an idle chat starts a turn with it, a busy one after its turn.
  enqueue: (chat: C, message: Queued) => void
}

export function openSpaceMessages<C extends Chat>({ on, chat, enqueue }: SpaceMessagesDeps<C>) {
  return {
    /** from's agent sends text to the space to: one hop more than the turn it's sent from, refused past the cap. */
    message(from: C, to: C, text: string): 'sent' | 'queued' {
      const hops = turnHops(from.entries) + 1
      if (hops > MAX_SPACE_HOPS) throw new Error(hopCapText(to.info.name))
      const idle = to.status === 'idle'
      enqueue(to, { text, report: { chatId: from.info.id, name: from.info.name, space: { hops } } })
      return idle ? 'sent' : 'queued'
    },
    /** A space's turn ended: its final reply goes back to each space whose message started it. */
    turnEnded(space: C, error?: string) {
      if (space.info.worker || !on()) return
      const { to, text } = repliesOwed(space.entries)
      for (const { chatId, hops } of to) {
        const sender = chat(chatId)
        if (!sender) continue
        enqueue(sender, { text, report: { chatId: space.info.id, name: space.info.name, ...(error && { error }), space: { hops, reply: true } } })
      }
    },
  }
}
