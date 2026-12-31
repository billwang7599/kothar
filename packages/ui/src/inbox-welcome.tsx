// What Home shows a new user, until the first message in any space: a line over its message box that asks for one, and
// under the box a few questions to start with and the community extensions there are. Loaded with the Inbox's list.
import { FIRST_SPACE_ID, type ExtensionInfo } from '@kothar/core/shared'
import { StarterChips } from './chat/starters.tsx'
import { SuggestedLine } from './chat/suggested-extensions.tsx'
import type { ChatView } from './state.ts'

/** In the place of the line that says what the spaces are doing. */
export const FIRST_LINE = 'What do you want to get done?'

const unused = (c: ChatView) => !c.items.length && !c.queue.length && !c.doneAt && c.status === 'idle'

/** General, while nobody has written to any space; undefined from the first message on, or when it's archived or gone. */
export const unusedFirstSpace = (chats: readonly ChatView[]) => (chats.every(unused) ? chats.find((c) => c.id === FIRST_SPACE_ID && !c.archived) : undefined)

type InboxWelcomeProps = {
  connected: boolean
  /** Sends a question to the space, as its message box would. */
  ask: (text: string) => void
  extensions: ExtensionInfo[]
  /** Say which community extensions there are. */
  suggest: boolean
}

export const InboxWelcome = ({ connected, ask, extensions, suggest }: InboxWelcomeProps) => (
  <div className="pb-16 text-center text-sm text-pretty text-muted" data-inbox-welcome>
    <StarterChips disabled={!connected} onPick={(starter) => ask(starter.prompt)} />
    {suggest && <SuggestedLine extensions={extensions} />}
  </div>
)
