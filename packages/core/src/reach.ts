// The one rule for which chats a chat may reach: list_chats, read_chat, search_chats, send_message and stop_chat use
// it, and so do a extension's host.reaches and host.reachable. A chat reaches its own workers. A chat that sees every
// chat (Home) also reaches every other chat except other chats' workers. With Spaces can see each other on
// (Settings → Permissions, settings.json spacesSeeEachOther), a space also reaches every other space, but never their
// workers, and never a chat an extension owns (Home). No chat reaches itself.
export type Reacher = { id: string; worker?: boolean; parentId?: string; extension?: string }

// A space: a top-level chat the user made. Home and other chats an extension declares aren't spaces.
export const isSpace = (chat: Reacher) => chat.parentId === undefined && !chat.worker && chat.extension === undefined

// Whether caller reaches chat only as one space reaches another: what may message it but never stop it.
export const reachesAsSpace = (caller: Reacher, chat: Reacher, spaces: boolean) =>
  spaces && chat.id !== caller.id && isSpace(caller) && isSpace(chat)

export const reaches = (caller: Reacher, chat: Reacher, seesAll: boolean, spaces = false) =>
  chat.worker ? chat.parentId === caller.id : chat.id !== caller.id && (seesAll || reachesAsSpace(caller, chat, spaces))
