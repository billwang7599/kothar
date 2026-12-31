// Messages between spaces (Settings → Permissions → Spaces can see each other). A space's agent sends one with
// send_message; it lands in the other space as a worker.report entry with `space`, drawn as "From <space>", never as the
// user's words, and wakes it as a subagent's report wakes its lead. When the turn it started ends, that turn's final
// reply goes back to the sender the same way, with `space.reply`. Each message counts a hop; a chain stops at
// MAX_SPACE_HOPS, so two spaces can't keep waking each other. Only the user's own words start a chain afresh: a turn
// a subagent's or extension's report, or an extension's message, starts carries on the chain of the turn before it, so
// a chain can't start over by going through a subagent or a background process.
// A chat that sees every chat (ExtensionChat.seesAll) messages a space the same way. It reaches spaces with the
// switch on or off, so the switch never holds back its messages or their replies.
// A sender never waits on a reply that won't come: if the other space is deleted or archived with the message still
// queued, the user takes it out of the queue, the switch goes off, or Kothar quits mid-answer, it hears why (UNANSWERED).
// A sender archived meanwhile gets the reply in its queue all the same, where it waits until the sender is unarchived.
// Which senders a turn's reply was handed to is kept in the answering space's folder (REPLIED_FILE), so a restart hands
// over only what never went: a reply the user took out of the sender's queue, or deleted from its log, stays gone.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { MAX_SPACE_HOPS, type ChatEntry, type SpaceMessage } from './shared.ts'
import { answersElsewhere, latestInputs, typed } from './turn-inputs.ts'
import { readSavedJson, saveJson } from './damaged-file.ts'
import { isRecord } from './util.ts'

export { MAX_SPACE_HOPS }

type Report = Extract<ChatEntry, { type: 'worker.report' }>

const spaceReports = (inputs: ChatEntry[]) => inputs.filter((e): e is Report & { space: NonNullable<Report['space']> } => e.type === 'worker.report' && e.space !== undefined)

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
const hopCapText = (name: string) =>
  `Not sent to "${name}": this chain of messages between spaces has already gone ${MAX_SPACE_HOPS} hops, which is as ` +
  'far as Kothar lets spaces wake each other. Finish with what you have and tell the user; they can send it on.'

/** Why a message between spaces got no answer: it's the reply's error, so the sender isn't left waiting for one. */
export const UNANSWERED = {
  deleted: 'That space was deleted before it answered.',
  archived: 'That space was archived before it answered.',
  removed: "The user took the message out of that space's queue before it ran, so it won't be answered.",
  off: 'Space messaging was turned off (Settings → Permissions → Spaces can see each other) before it answered.',
  allowAll:
    "It wasn't delivered: that space is on Allow all, and the user hasn't agreed to this message or has stopped always " +
    'allowing them. Sending it again asks them first.',
} as const

/** The turn (its input's `at`) whose reply went back, and the senders it went to. */
export type Replied = { at: string; sent: string[] }
const REPLIED_FILE = 'space-replies.json'

/**
 * What a space's folder says its latest reply went to; none for a space that never replied, or a file that's damaged
 * (moved aside) or can't be read. The user isn't told: the space's log and its senders' then say who was answered.
 */
export function readReplied(dir: string): Replied | undefined {
  const saved = readSavedJson(join(dir, REPLIED_FILE), (value): Replied | undefined =>
    isRecord(value) && typeof value.at === 'string' && Array.isArray(value.sent)
      ? { at: value.at, sent: value.sent.filter((id): id is string => typeof id === 'string') }
      : undefined,
  )
  return saved.is === 'read' ? saved.value : undefined
}

export const saveReplied = (dir: string, replied: Replied) => saveJson(join(dir, REPLIED_FILE), replied)

type QueuedReport = { chatId: string; name: string; error?: string; space?: SpaceMessage }
type Chat = {
  info: { id: string; name: string; worker?: boolean; extension?: string; archived?: boolean }
  entries: ChatEntry[]
  status: string
  // Set while an ended turn's changes are summed up, before its reply goes back (chat.ts).
  finishing?: Promise<void>
  queue: { report?: QueuedReport; again?: true }[]
}
type Queued = { text: string; report: { chatId: string; name: string; error?: string; space: SpaceMessage } }

export type SpaceMessagesDeps<C extends Chat> = {
  // Whether a sender's messages are answered: Settings → Permissions → Spaces can see each other, and always for a chat
  // that sees every chat.
  open: (senderId: string) => boolean
  // A chat the user can see, by id.
  chat: (chatId: string) => C | undefined
  // Every chat, for taking the messages still queued out of each when the switch goes off.
  chats: () => Iterable<C>
  // As a subagent's report is queued for its lead: an idle chat starts a turn with it, a busy one after its turn.
  enqueue: (chat: C, message: Queued) => void
  // As enqueue, but a sender that can't start a turn now keeps the reply in its queue, to run once it can (turn.ts
  // deliver): it counts as sent, so a restart doesn't hand it over again.
  deliver: (chat: C, message: Queued) => void
  // Replaces a chat's queue (turn-queue.ts setQueue), saved.
  setQueue: (chat: C, queue: C['queue']) => void
  // Which senders the space's latest reply went to (readReplied), and keeping that (saveReplied).
  replied: (space: C) => Replied | undefined
  setReplied: (space: C, replied: Replied) => void
  // Whether a message the user wasn't asked about needs their yes to reach the space now (send-consent.ts).
  // sender: undefined when it's gone, and what the user allowed it with it.
  needsYes: (sender: C | undefined, space: C) => boolean
}

// A message from another space still waiting in the queue, not a reply to one of this space's own.
const isQuestion = (q: { report?: QueuedReport }) => q.report?.space !== undefined && !q.report.space.reply

export function openSpaceMessages<C extends Chat>({ open, chat, chats, enqueue, deliver, setQueue, replied, setReplied, needsYes }: SpaceMessagesDeps<C>) {
  // Only queued, not run: for a sender that's archived, until it's unarchived (core.ts runs its queue then).
  const hold = (sender: C, message: Queued) => setQueue(sender, [...sender.queue, { id: randomUUID().slice(0, 8), ...message } as C['queue'][number]])
  // Each sender gets the space's reply (or, with no answer coming, why not) once. A sender that's archived gets it in
  // its queue, to run once it's unarchived, and one that can't start a turn now keeps it there until it can (deliver).
  // One that can't take it at all (Kothar quitting) is skipped, so one sender never keeps the rest from hearing.
  // Returns the senders it went to.
  const replyTo = (space: C, to: { chatId: string; hops: number }[], text: string, error?: string, put = deliver) => {
    const once = new Map<string, number>()
    for (const { chatId, hops } of to) once.set(chatId, Math.max(once.get(chatId) ?? 0, hops))
    const sent: string[] = []
    for (const [chatId, hops] of once) {
      const sender = chat(chatId)
      if (!sender || sender === space) continue
      const message = { text, report: { chatId: space.info.id, name: space.info.name, ...(error && { error }), space: { hops, reply: true as const } } }
      try {
        ;(sender.info.archived ? hold : put)(sender, message)
        sent.push(chatId)
      } catch (problem) {
        console.error(`Kothar couldn't tell "${sender.info.name}" about its message to "${space.info.name}":`, problem)
      }
    }
    return sent
  }
  // A turn's reply to its senders. One the switch went off for hears only that it won't come: the reply stays here.
  const answer = (space: C, to: { chatId: string; hops: number }[], text: string, error?: string, put = deliver) => [
    ...replyTo(space, to.filter((t) => open(t.chatId)), text, error, put),
    ...replyTo(space, to.filter((t) => !open(t.chatId)), '', UNANSWERED.off, put),
  ]
  // A turn's reply went to sent: kept with what went before for the same turn, so a restart doesn't hand it over again.
  const keepReplied = (space: C, at: string | undefined, sent: string[]) => {
    if (at === undefined || !sent.length) return
    const before = replied(space)
    const all = before?.at === at ? [...new Set([...before.sent, ...sent])] : sent
    try {
      setReplied(space, { at, sent: all })
    } catch (problem) {
      console.error(`Kothar couldn't note where "${space.info.name}"'s reply went:`, problem)
    }
  }
  const inputAt = (space: C) => {
    const { end } = latestInputs(space.entries)
    return end < 0 ? undefined : space.entries[end]!.at
  }
  /**
   * The space's last turn, which other spaces' messages started, is over, but its reply never went back: each sender it
   * hasn't gone to (REPLIED_FILE) gets it now, with why the turn ended early, if it did. For a space from before that
   * file, that's each with no reply from it since that message in its log or queue.
   */
  const handOver = (space: C, put: SpaceMessagesDeps<C>['deliver']) => {
    const { to, text } = repliesOwed(space.entries)
    if (!to.length) return
    const { end } = latestInputs(space.entries)
    const at = space.entries[end]!.at
    const ended = space.entries.slice(end + 1).findLast((e) => e.type === 'turn.completed' || e.type === 'session.ended')
    if (!ended) return
    const fromSpace = (r: { chatId: string; space?: { reply?: true } } | undefined) => r?.chatId === space.info.id && r.space?.reply === true
    const went = replied(space)
    const owed = to.filter(({ chatId }) => {
      const sender = chat(chatId)
      if (!sender) return false
      // A later turn's reply went since, and the user undid that turn: this one's went before it.
      if (went) return went.at < at || (went.at === at && !went.sent.includes(chatId))
      const logged = sender.entries.some((e) => e.type === 'worker.report' && fromSpace(e) && e.at >= at)
      return !logged && !sender.queue.some((q) => fromSpace(q.report))
    })
    if (!owed.length) return
    keepReplied(space, at, answer(space, owed, text, ended.error, put))
  }
  const questionsIn = (queue: readonly { report?: QueuedReport }[]) =>
    queue.filter(isQuestion).map((q) => ({ chatId: q.report!.chatId, hops: q.report!.space!.hops }))
  /**
   * The messages from other spaces still queued in space will never run (it's deleted or archived, or the user took
   * them out): each sender hears why. take: also take them out of its queue. A space deleted while its last turn's
   * changes are still summed up has answered already: that reply goes first, as nothing is left to send it afterwards.
   */
  const unanswered = (space: C, why: string, queue: C['queue'] = space.queue, take = false) => {
    if (space.info.worker) return
    if (why === UNANSWERED.deleted && space.finishing) handOver(space, deliver)
    const questions = questionsIn(queue)
    if (!questions.length) return
    if (take) setQueue(space, space.queue.filter((q) => !queue.includes(q) || !isQuestion(q)))
    replyTo(space, questions, '', why)
  }

  const checkHops = (from: C, to: C) => {
    const hops = turnHops(from.entries) + 1
    if (hops > MAX_SPACE_HOPS) throw new Error(hopCapText(to.info.name))
    return hops
  }

  return {
    /** Throws, in words for the agent, when a message from's agent sends to now would go past the cap. */
    checkHops,
    /**
     * from's agent sends text to the space to: one hop more than the turn it's sent from, refused past the cap.
     * allowed: the user said yes to it (send-consent.ts).
     */
    message(from: C, to: C, text: string, allowed?: true): 'sent' | 'queued' {
      const hops = checkHops(from, to)
      const report = { chatId: from.info.id, name: from.info.name, space: { hops, ...(allowed && { allowed }) } }
      enqueue(to, { text, report })
      // An idle space's waits too while Kothar is offline, or behind a message the user is editing.
      return to.queue.some((q) => q.report === report) ? 'queued' : 'sent'
    },
    /**
     * A space's turn ended: its final reply goes back to each space whose message started it (answer).
     */
    turnEnded(space: C, error?: string) {
      if (space.info.worker) return
      const { to, text } = repliesOwed(space.entries)
      if (!to.length) return
      keepReplied(space, inputAt(space), answer(space, to, text, error))
    },
    /** Whether the space's latest turn answers other spaces and not the user: its reply, or why there's none, is theirs. */
    answersElsewhere: (space: C) =>
      answersElsewhere(space.entries, (id) => {
        const sender = chat(id)
        return !!sender && sender !== space && !sender.info.archived && open(id)
      }),
    unanswered,
    /**
     * What of a queue may start the space's turn now. A message that needs the user's yes by now (the space was put on
     * Allow all, or its sender's Always allow taken back, while it waited) is left out, and its sender hears so. One tried again reached the space before.
     */
    delivers<Q extends { report?: QueuedReport; again?: true }>(space: C, queue: Q[]): Q[] {
      const refused = queue.filter((q) => {
        if (!isQuestion(q) || q.again || q.report!.space!.allowed) return false
        return needsYes(chat(q.report!.chatId), space)
      })
      if (!refused.length) return queue
      replyTo(space, questionsIn(refused), '', UNANSWERED.allowAll)
      return queue.filter((q) => !refused.includes(q))
    },
    /** The switch went off: other spaces' messages that haven't run yet won't, and their senders hear so. Those of a chat that sees every chat stay. */
    turnedOff() {
      for (const space of [...chats()]) {
        unanswered(space, UNANSWERED.off, space.queue.filter((q) => q.report && !open(q.report.chatId)), true)
      }
    },
    /**
     * At start, before anything runs: a space whose last turn a message from another space started, and that ended
     * (or was cut off) while Kothar quit, before its reply went back: it goes now (handOver). put queues without sending.
     */
    restarted(space: C, put: (chat: C, message: Queued) => void) {
      if (!space.info.worker) handOver(space, put)
    },
  }
}
