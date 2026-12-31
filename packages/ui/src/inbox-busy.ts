// What the line under the Inbox's message box says of a space that isn't idle: what it's doing, and what a message sent now
// does. The chat's own box says the same of itself (chat/composer.tsx composerWords).
import { replyOutcome } from './chat/reply-actions.tsx'
import { pendingIn, questionsIn, waitsOnOf, type ChatView } from './state.ts'

/**
 * Whether the space waits on something a message puts an end to: an extension's own question to the user (a plan), or
 * Reconnect's wait for the connection, the service or a usage limit. The core ends the wait and hands the message over
 * (turn.ts sendMessage).
 */
export const goesNow = (space: ChatView) => waitsOnOf(space) !== undefined

/** What sending to a space that's at work or waits does, said before the user sends. Nothing for an idle one: it starts. */
export function whileBusy(space: ChatView, name: string, online: boolean): string | undefined {
  if (space.status === 'idle') return undefined
  if (!online) return `You’re offline. This goes to ${name} when you’re back.`
  if (space.status === 'stopping') return `${name} is stopping. This goes once it’s stopped.`
  const joins = replyOutcome(space) === 'Steered'
  // The turn takes nothing in until the card is answered; sending doesn't answer it.
  if (pendingIn(space).length || questionsIn(space).length) return `${name} is waiting on you below. ${joins ? 'This joins in once you answer.' : 'This goes after that.'}`
  switch (waitsOnOf(space)) {
    case 'you':
      return `${name} is waiting on you below. This goes as your answer.`
    case 'paused':
      return `${name} is paused. This goes now and ends the pause.`
    case 'connection':
      return `${name} is waiting for the connection. This goes now instead.`
    case 'service':
      return `${name} is waiting for its AI’s service. This goes now instead.`
  }
  return joins ? `${name} is working. This joins what it’s doing.` : `${name} is busy. This waits its turn.`
}
