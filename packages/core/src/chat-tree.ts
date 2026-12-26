// How chats sit below each other: a space at the top, its subagents below it, theirs below them. Who is above and below
// a chat, whose permission switches it follows, and whether any chat keeps an engine busy. It reads the core's chats as
// they are at each call and keeps nothing.
import type { Chat } from './chat.ts'
import type { Settings } from './settings-type.ts'

export function openChatTree({ chats, settings }: { chats: ReadonlyMap<string, Chat>; settings: Settings }) {
  const parentOf = (chat: Chat) => (chat.info.parentId === undefined ? undefined : chats.get(chat.info.parentId))

  // The chats above a chat and the chat itself, the space first.
  const chainOf = (chat: Chat): Chat[] => {
    const parent = parentOf(chat)
    return parent ? [...chainOf(parent), chat] : [chat]
  }

  // The space a chat is in: the top of its chain, itself for a space.
  const spaceChatOf = (chat: Chat): Chat => {
    const parent = parentOf(chat)
    return parent ? spaceChatOf(parent) : chat
  }

  const childrenOf = (chat: Chat) => [...chats.values()].filter((c) => c.info.parentId === chat.info.id)

  // A chat and everything below it: each chat before its children, a child's whole family before the next child's.
  // Removing and stopping walk it in this order.
  const familyOf = (chat: Chat): Chat[] => [chat, ...childrenOf(chat).flatMap(familyOf)]

  // A chat's permission switches, nearest first: its own, then each chat above it (a subagent follows its space live),
  // then the defaults in settings.
  const switchesOf = (chat: Chat) => [...chainOf(chat).reverse().map((c) => c.info), settings]

  const engineBusy = (engine: string) => [...chats.values()].some((chat) => chat.info.engine === engine && chat.status !== 'idle')

  return { parentOf, chainOf, spaceChatOf, childrenOf, familyOf, switchesOf, engineBusy }
}
