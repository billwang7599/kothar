// The user's yes to a message for a chat on Allow all. That chat acts on whatever it's sent with nothing to stop it, and
// the sender may only be passing on what a web page it read told it to. asksFirst is the one place that says whose
// messages are asked about: Home's alone today.
import type { PermissionRequest } from '@kothar/extension-api'
import { withoutBidiControls } from './shared.ts'

type Chat = { info: { id: string; name: string; worker?: boolean }; status: string }

export type SendConsentDeps<C extends Chat> = {
  /** Whether this sender's messages to a chat on Allow all need the user's yes. */
  asksFirst: (senderId: string) => boolean
  /** Whether the chat runs on Allow all now: its own switch, else what it inherits (shared.ts allowsAll). */
  allowsAll: (chat: C) => boolean
  /** A card in the sender's turn only the user answers, or the sender's own Allow all (turn-asks.ts userOnly). */
  ask: (sender: C, request: Omit<PermissionRequest, 'type' | 'requestId'>) => Promise<{ allow: boolean; rule: string }>
}

/** The card: the message last, whole, so nothing written in it can pass for Kothar's own words above it. */
const cardOf = (to: string, text: string): Omit<PermissionRequest, 'type' | 'requestId'> => {
  const name = withoutBidiControls(to).replace(/\s+/g, ' ')
  return {
    name: `Send a message to "${name}"`,
    summary: `"${name}" is on Allow all, so it can act on this without asking you.\n\nMessage:\n${text}`,
    kind: 'other',
    input: { to: name, text },
    buttons: { allow: 'Send message', deny: 'Don’t send' },
  }
}

export function openSendConsent<C extends Chat>({ asksFirst, allowsAll, ask }: SendConsentDeps<C>) {
  return {
    /**
     * Before anything is sent or queued: true once the user said yes, undefined when no yes was needed. Otherwise it
     * throws, in words for the agent.
     */
    async ask(from: C, to: C, text: string): Promise<true | undefined> {
      // A sender's own subagent on Allow all because the sender is gets nothing the sender couldn't do itself.
      if (!asksFirst(from.info.id) || !allowsAll(to) || (to.info.worker && allowsAll(from))) return undefined
      const { allow, rule } = await ask(from, cardOf(to.info.name, text))
      // A yes that comes as a stopped turn winds down sends nothing.
      if (allow && from.status !== 'stopping') return true
      const why = !allow && rule === 'You' ? 'The user said no' : 'Your turn ended before the user answered'
      throw new Error(`${why}: nothing was sent to "${to.info.name}". Don't send it again unless they ask for it.`)
    },
    /** As a message the user wasn't asked about is about to reach to: whether it needs their yes after all. */
    missing: (from: C, to: C) => asksFirst(from.info.id) && allowsAll(to) && !allowsAll(from),
  }
}
