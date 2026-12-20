// Messages between spaces (Settings → Permissions → Spaces can see each other). A space's agent sends one with
// send_message; it lands in the other space as a worker.report entry with `space`, drawn as "From <space>", never as the
// user's words, and wakes it as a subagent's report wakes its lead. When the turn it started ends, that turn's final
// reply goes back to the sender the same way, with `space.reply`. Each message counts a hop; a chain stops at
// MAX_SPACE_HOPS, so two spaces can't keep waking each other. Only the user's own words start a chain afresh: a turn
// a subagent's or extension's report, or an extension's message, starts carries on the chain of the turn before it, so
// a chain can't start over by going through a subagent or a background process.
// A sender never waits on a reply that won't come: if the other space is deleted or archived with the message still
// queued, the user takes it out of the queue, the switch goes off, or Kothar quits mid-answer, it hears why (UNANSWERED).
import { MAX_SPACE_HOPS, type ChatEntry } from './shared.ts'

export { MAX_SPACE_HOPS }

type Report = Extract<ChatEntry, { type: 'worker.report' }>

// What started a turn: its message and the reports logged with it (one `at`), as retry reads them.
const isInput = (e: ChatEntry) => (e.type === 'user.message' && !e.midTurn) || (e.type === 'worker.report' && !e.quiet)

/** The input entries of the latest turn that started before before, where they start and where they end in the log. */
function latestInputs(entries: readonly ChatEntry[], before = entries.length): { inputs: ChatEntry[]; start: number; end: number } {
  const end = entries.findLastIndex((e, i) => i < before && isInput(e))
  if (end < 0) return { inputs: [], start: end, end }
  const at = entries[end]!.at
  let start = end
  while (start > 0 && isInput(entries[start - 1]!) && entries[start - 1]!.at === at) start--
  return { inputs: entries.slice(start, end + 1), start, end }
}

const spaceReports = (inputs: ChatEntry[]) => inputs.filter((e): e is Report & { space: NonNullable<Report['space']> } => e.type === 'worker.report' && e.space !== undefined)

// The user typed it: not a report, a message between spaces, or a message an extension sent (ExtensionHost.send).
const typed = (e: ChatEntry) => e.type === 'user.message' && e.from === undefined

/**
 * How many hops led to the chat's latest turn: the most its space messages and replies carry, 0 for none. A turn the
 * user's words started counts only those; one a subagent's or extension's report or an extension's message started
 * carries on the count of the turn before it, back to the last the user or a message between spaces started.
 */
export function turnHops(entries: readonly ChatEntry[]): number {
  let hops = 0
  for (let before = entries.length; ; ) {
    const { inputs, start } = latestInputs(entries, before)
    const spaces = spaceReports(inputs)
    hops = Math.max(hops, ...spaces.map((e) => e.space.hops))
    if (!inputs.length || inputs.some(typed) || spaces.length === inputs.length) return hops
    before = start
  }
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

/** Why a message between spaces got no answer: it's the reply's error, so the sender isn't left waiting for one. */
export const UNANSWERED = {
  deleted: 'That space was deleted before it answered.',
  archived: 'That space was archived before it answered.',
  removed: "The user took the message out of that space's queue before it ran, so it won't be answered.",
  off: 'Space messaging was turned off (Settings → Permissions → Spaces can see each other) before it answered.',
} as const

type QueuedReport = { chatId: string; name: string; error?: string; space?: { hops: number; reply?: true } }
type Chat = {
  info: { id: string; name: string; worker?: boolean; extension?: string }
  entries: ChatEntry[]
  status: string
  queue: { report?: QueuedReport }[]
}
type Queued = { text: string; report: { chatId: string; name: string; error?: string; space: { hops: number; reply?: true } } }

export type SpaceMessagesDeps<C extends Chat> = {
  // Settings → Permissions → Spaces can see each other.
  on: () => boolean
  // A chat the user can see, by id.
  chat: (chatId: string) => C | undefined
  // Every chat, for taking the messages still queued out of each when the switch goes off.
  chats: () => Iterable<C>
  // As a subagent's report is queued for its lead: an idle chat starts a turn with it, a busy one after its turn.
  enqueue: (chat: C, message: Queued) => void
  // Replaces a chat's queue (turn-queue.ts setQueue), saved.
  setQueue: (chat: C, queue: C['queue']) => void
}

// A message from another space still waiting in the queue, not a reply to one of this space's own.
const isQuestion = (q: { report?: QueuedReport }) => q.report?.space !== undefined && !q.report.space.reply
const isSpace = (chat: Chat) => !chat.info.worker && chat.info.extension === undefined

export function openSpaceMessages<C extends Chat>({ on, chat, chats, enqueue, setQueue }: SpaceMessagesDeps<C>) {
  // Each sender gets the space's reply (or, with no answer coming, why not) once. A sender that can't take it now
  // (archived, or Kothar quitting) is skipped, so one sender never keeps the rest from hearing.
  const replyTo = (space: C, to: { chatId: string; hops: number }[], text: string, error?: string, put = enqueue) => {
    const once = new Map<string, number>()
    for (const { chatId, hops } of to) once.set(chatId, Math.max(once.get(chatId) ?? 0, hops))
    for (const [chatId, hops] of once) {
      const sender = chat(chatId)
      if (!sender || sender === space) continue
      try {
        put(sender, { text, report: { chatId: space.info.id, name: space.info.name, ...(error && { error }), space: { hops, reply: true } } })
      } catch (problem) {
        console.error(`Kothar couldn't tell "${sender.info.name}" about its message to "${space.info.name}":`, problem)
      }
    }
  }
  const questionsIn = (queue: C['queue']) =>
    queue.filter(isQuestion).map((q) => ({ chatId: q.report!.chatId, hops: q.report!.space!.hops }))
  /**
   * The messages from other spaces still queued in space will never run (it's deleted or archived, or the user took
   * them out): each sender hears why. take: also take them out of its queue.
   */
  const unanswered = (space: C, why: string, queue: C['queue'] = space.queue, take = false) => {
    if (!isSpace(space)) return
    const questions = questionsIn(queue)
    if (!questions.length) return
    if (take) setQueue(space, space.queue.filter((q) => !queue.includes(q) || !isQuestion(q)))
    replyTo(space, questions, '', why)
  }

  return {
    /** from's agent sends text to the space to: one hop more than the turn it's sent from, refused past the cap. */
    message(from: C, to: C, text: string): 'sent' | 'queued' {
      const hops = turnHops(from.entries) + 1
      if (hops > MAX_SPACE_HOPS) throw new Error(hopCapText(to.info.name))
      const idle = to.status === 'idle'
      enqueue(to, { text, report: { chatId: from.info.id, name: from.info.name, space: { hops } } })
      return idle ? 'sent' : 'queued'
    },
    /**
     * A space's turn ended: its final reply goes back to each space whose message started it. With the switch turned
     * off meanwhile, the reply stays in this space and its senders hear only that it won't come.
     */
    turnEnded(space: C, error?: string) {
      if (space.info.worker) return
      const { to, text } = repliesOwed(space.entries)
      if (on()) replyTo(space, to, text, error)
      else replyTo(space, to, '', UNANSWERED.off)
    },
    unanswered,
    /** The switch went off: the messages from other spaces that haven't run yet won't, and their senders hear so. */
    turnedOff() {
      for (const space of [...chats()]) unanswered(space, UNANSWERED.off, space.queue, true)
    },
    /**
     * At start, before anything runs: a space whose last turn a message from another space started, and that ended
     * (or was cut off) while Kothar quit, before its reply went back. Each sender with no reply from it since that
     * message, in its log or queue, gets it now, with why the turn ended early, if it did. put queues without sending.
     */
    restarted(space: C, put: (chat: C, message: Queued) => void) {
      if (!isSpace(space)) return
      const { to, text } = repliesOwed(space.entries)
      if (!to.length) return
      const { end } = latestInputs(space.entries)
      const at = space.entries[end]!.at
      const ended = space.entries.slice(end + 1).findLast((e) => e.type === 'turn.completed' || e.type === 'session.ended')
      if (!ended) return
      const fromSpace = (r: { chatId: string; space?: { reply?: true } } | undefined) => r?.chatId === space.info.id && r.space?.reply === true
      const owed = to.filter(({ chatId }) => {
        const sender = chat(chatId)
        if (!sender) return false
        const logged = sender.entries.some((e) => e.type === 'worker.report' && fromSpace(e) && e.at >= at)
        return !logged && !sender.queue.some((q) => fromSpace(q.report))
      })
      const error = ended.error
      if (on()) replyTo(space, owed, text, error, put)
      else replyTo(space, owed, '', UNANSWERED.off, put)
    },
  }
}
