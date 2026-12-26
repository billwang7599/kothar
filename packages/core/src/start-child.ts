// A subagent with its first message: what spawn_subagent and an extension's host.createChat with a task both start. One
// whose message can't be sent (its engine is off, no model in its list can run, the work folder can't be made, Kothar is
// quitting) has nothing to do and nobody to report to, so it goes again, and the caller hears why.
import type { Chat } from './chat.ts'
import type { ChatInfo } from './shared.ts'
import { messageOf } from './util.ts'

export type StartChildDeps<Spec> = {
  createChild: (parentId: string, spec: Spec) => ChatInfo
  chat: (chatId: string) => Chat | undefined
  familyOf: (chat: Chat) => Chat[]
  // Removes chats with their folders and worktrees, without checks (chat-lifecycle.ts).
  removeChats: (family: Chat[]) => void
}

// Whether the chat has its message, or may have: its turn began, or the message waits in its queue (for a slot, or for
// Kothar to be online). Such a chat is never removed, whatever was thrown after.
const mayHaveMessage = (chat: Chat) => chat.turns > 0 || chat.status !== 'idle' || chat.queue.length > 0

export function openStartChild<Spec>({ createChild, chat: chatOf, familyOf, removeChats }: StartChildDeps<Spec>) {
  const removeUnsent = (chatId: string) => {
    const chat = chatOf(chatId)
    if (!chat || mayHaveMessage(chat)) return
    try {
      removeChats(familyOf(chat))
    } catch (error) {
      console.error(`Kothar couldn't remove the subagent "${chat.info.name}", which never started: ${messageOf(error)}`)
    }
  }

  // send: hands the chat its first message, or throws why it can't.
  return (parentId: string, spec: Spec, send: (chatId: string) => void): ChatInfo => {
    const info = createChild(parentId, spec)
    try {
      send(info.id)
    } catch (error) {
      removeUnsent(info.id)
      throw error
    }
    return info
  }
}
