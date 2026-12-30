// The user's yes to a message for a chat on Allow all. That chat acts on whatever it's sent with nothing to stop it, and
// the sender may only be passing on what a web page it read told it to. Always allow on the card covers one sender and
// one space, by id, until the user takes it back: the ids are kept with the sender (ChatInfo.mayMessage in its
// chat.json), and only the user's click adds one.
import type { PermissionRequest } from '@kothar/extension-api'
import { withoutBidiControls } from './shared.ts'
import type { AlwaysMessage } from './turn-asks.ts'

type Chat = { info: { id: string; name: string; worker?: boolean; mayMessage?: string[] }; status: string }

export type SendConsentDeps<C extends Chat> = {
  /** Whether messages from one chat to another on Allow all need the user's yes. */
  asksFirst: (from: C, to: C) => boolean
  /** Whether the chat runs on Allow all now: its own switch, else what it inherits (shared.ts allowsAll). */
  allowsAll: (chat: C) => boolean
  /**
   * A card in the sender's turn only the user answers, or the sender's own Allow all (turn-asks.ts userOnly). always:
   * the space it offers to always allow.
   */
  ask: (sender: C, request: Omit<PermissionRequest, 'type' | 'requestId'>, always?: AlwaysMessage) => Promise<{ allow: boolean; rule: string }>
  chats: () => Iterable<C>
  /** Saves the ids a chat may message without asking; undefined for none. */
  save: (chat: C, mayMessage: string[] | undefined) => void
}

/** A chat's name on the card: on one line, and turning nothing around it. */
const shownName = (name: string) => withoutBidiControls(name).replace(/\s+/g, ' ')

/** The card: the message last, whole, so nothing written in it can pass for Kothar's own words above it. */
const cardOf = (name: string, text: string): Omit<PermissionRequest, 'type' | 'requestId'> => ({
  name: `Send a message to "${name}"`,
  summary: `"${name}" is on Allow all, so it can act on this without asking you.\n\nMessage:\n${text}`,
  kind: 'other',
  input: { to: name, text },
  buttons: { allow: 'Send message', deny: 'Don’t send' },
})

export function openSendConsent<C extends Chat>({ asksFirst, allowsAll, ask, chats, save }: SendConsentDeps<C>) {
  const needsYes = (from: C, to: C) => asksFirst(from, to) && allowsAll(to) && !from.info.mayMessage?.includes(to.info.id)

  /** Takes the user's Always allow back: from's messages to the space with this id are asked about again. */
  const askAgain = (from: C, toId: string) => {
    if (!from.info.mayMessage?.includes(toId)) return
    const left = from.info.mayMessage.filter((id) => id !== toId)
    save(from, left.length ? left : undefined)
  }

  return {
    /**
     * Before anything is sent or queued: true once the user said yes to this message, undefined when no yes was needed
     * (delivery then checks again). Otherwise it throws, in words for the agent.
     */
    async ask(from: C, to: C, text: string): Promise<true | undefined> {
      // A sender's own subagent on Allow all because the sender is gets nothing the sender couldn't do itself.
      if (!needsYes(from, to) || (to.info.worker && allowsAll(from))) return undefined
      const name = shownName(to.info.name)
      const { allow, rule } = await ask(from, cardOf(name, text), to.info.worker ? undefined : { chatId: to.info.id, name })
      // A yes that comes as a stopped turn winds down sends nothing.
      if (allow && from.status !== 'stopping') return true
      const why = !allow && rule === 'You' ? 'The user said no' : 'Your turn ended before the user answered'
      throw new Error(`${why}: nothing was sent to "${to.info.name}". Don't send it again unless they ask for it.`)
    },
    /**
     * As a message the user wasn't asked about is about to reach to: whether it needs their yes after all. A sender
     * that's gone (deleted, or its files damaged) has nothing left that says it may.
     */
    missing: (from: C | undefined, to: C) => (from ? needsYes(from, to) && !allowsAll(from) : allowsAll(to)),
    /** The user clicked Always allow on from's card for the space with this id. */
    allowAlways(from: C, toId: string) {
      if (!from.info.mayMessage?.includes(toId)) save(from, [...(from.info.mayMessage ?? []), toId])
    },
    askAgain,
    /** A chat was deleted: nobody may message it any more. What it could message went with its own folder. */
    forget(chatId: string) {
      for (const chat of chats()) askAgain(chat, chatId)
    },
  }
}
