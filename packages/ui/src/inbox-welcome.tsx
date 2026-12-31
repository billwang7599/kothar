// What Home says under its message box while General has no message yet: what to ask it, a few questions to start with,
// and for a new user the community extensions there are. Loaded with the Inbox's list.
import { FIRST_SPACE_ID, type ExtensionInfo } from '@kothar/core/shared'
import { StarterChips } from './chat/starters.tsx'
import { SuggestedLine } from './chat/suggested-extensions.tsx'
import type { ChatView } from './state.ts'

export const askAnything = (name: string) => `Ask ${name} anything.`

/** General, while nobody has written to it; undefined once it has a message, or is archived or gone. */
export const unusedFirstSpace = (chats: readonly ChatView[]) =>
  chats.find((c) => c.id === FIRST_SPACE_ID && !c.archived && !c.items.length && !c.queue.length && c.status === 'idle')

type InboxWelcomeProps = {
  space: ChatView
  connected: boolean
  /** Sends a question to the space, as its message box would. */
  ask: (text: string) => void
  extensions: ExtensionInfo[]
  /** Say which community extensions there are. */
  suggest: boolean
}

export const InboxWelcome = ({ space, connected, ask, extensions, suggest }: InboxWelcomeProps) => (
  <div className="pb-16 text-center text-sm text-pretty text-muted" data-inbox-welcome>
    <p>{askAnything(space.name)}</p>
    <StarterChips disabled={!connected} className="mt-12" onPick={(starter) => ask(starter.prompt)} />
    {suggest && <SuggestedLine extensions={extensions} />}
  </div>
)
