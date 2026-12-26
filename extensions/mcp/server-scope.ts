// Which servers a chat gets, and so whether a call is allowed: every rule about it, and nothing about how it's shown.
//
// A chat gets the servers switched on in Settings, then on in its space, and not switched off for the chat. A server is
// on in every space by default (spaces 'all'), unless a space switches it off (its lead chat's off file); or off unless
// a space turns it on (spaces lists those). A subagent gets its space's servers, less any switched off for it alone or
// for the subagent that started it. Read afresh on every question, so a switch counts at once for calls, and from the
// chat's next message for the tools its session lists.
import type { ChatSummary, ExtensionHost } from '@kothar/extension-api'
import type { ServerConfig, Store } from './store.ts'

// Each chat's servers switched off for it alone, in its own folder (so it goes with the chat).
export const CHAT_OFF_FILE = 'servers-off.json'

type Chat = Pick<ChatSummary, 'id' | 'parentId'>

/** On anywhere: on in every space, or in some. */
export const onAnywhere = (server: ServerConfig) => server.enabled && (server.spaces === 'all' || server.spaces.length > 0)

// What the server's own setting says of a space: on in every one, or the space is in its list.
const onByDefault = (server: ServerConfig, spaceId: string | undefined) =>
  server.spaces === 'all' || (spaceId !== undefined && server.spaces.includes(spaceId))

// store and host: undefined until the extension has started, when no chat has any server.
export type ScopeDeps = {
  store: () => Pick<Store, 'servers' | 'server' | 'put'> | undefined
  host: () => Pick<ExtensionHost, 'space' | 'chatStorage'> | undefined
}

export function openServerScope({ store, host }: ScopeDeps) {
  const spaceIdOf = (chatId: string) => {
    try {
      return host()?.space(chatId)?.id
    } catch {
      return undefined
    }
  }
  // The space a chat is in: its top chat's id (a space's lead chat, or Home), which is the space's own id.
  const spaceOf = (chat: Chat) => spaceIdOf(chat.id) ?? (chat.parentId ? spaceIdOf(chat.parentId) : chat.id)

  // The servers in one chat's off file: a space's, in its lead chat's; or a subagent's own.
  const offFor = (chatId: string): string[] => {
    try {
      const saved: unknown = JSON.parse(host()?.chatStorage(chatId).read(CHAT_OFF_FILE) ?? '[]')
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  }
  const setOff = (chatId: string, serverIds: string[]) =>
    host()?.chatStorage(chatId).write(CHAT_OFF_FILE, `${JSON.stringify([...new Set(serverIds)])}\n`)

  // Everything switched off for a chat: by its space, for itself alone, and for the chat that started it.
  const offIn = (chat: Chat) => {
    const spaceId = spaceOf(chat)
    return [...new Set([...offFor(chat.id), ...(chat.parentId ? offFor(chat.parentId) : []), ...(spaceId && spaceId !== chat.id ? offFor(spaceId) : [])])]
  }

  // Whether a server is on in a space.
  const onForSpace = (server: ServerConfig, spaceId: string | undefined) =>
    server.enabled && spaceId !== undefined && onByDefault(server, spaceId) && !offFor(spaceId).includes(server.id)

  // The servers a chat gets.
  const serversFor = (chat: Chat) => {
    const saved = store()
    if (!saved) return []
    const off = offIn(chat)
    const spaceId = spaceOf(chat)
    return saved.servers().filter((server) => server.enabled && onByDefault(server, spaceId) && !off.includes(server.id))
  }

  // The servers a chat can switch: in a space's lead chat (or Home) every one on in Settings, each for the whole space;
  // in a subagent, the ones on in its space, each for it alone.
  const switchable = (chat: Chat) => {
    const servers = store()?.servers() ?? []
    if (!chat.parentId) return servers.filter((server) => server.enabled)
    const spaceId = spaceOf(chat)
    return servers.filter((server) => onForSpace(server, spaceId))
  }

  // Turns a server on or off for a whole space, from its next message. A server on in every space by default is turned
  // off with the space's off file; one off by default is turned on by adding the space to its list. Both are formats
  // Kothar 0.4.1 reads the same way.
  const setForSpace = (spaceId: string, serverId: string, on: boolean) => {
    const saved = store()
    const server = saved?.server(serverId)
    if (!saved || !server) return
    const off = offFor(spaceId)
    const rest = off.filter((id) => id !== serverId)
    // On in every space, a space switched on or off here is still a pick of its own, kept for when every space goes off.
    const picked = server.spaces === 'all' ? (server.picked ?? []).filter((id) => id !== spaceId) : []
    if (on) {
      if (rest.length !== off.length) setOff(spaceId, rest)
      if (server.spaces === 'all') saved.put({ ...server, picked: [...picked, spaceId] })
      else if (!server.spaces.includes(spaceId)) saved.put({ ...server, spaces: [...server.spaces, spaceId] })
    } else if (server.spaces === 'all') {
      setOff(spaceId, [...off, serverId])
      if (server.picked?.includes(spaceId)) saved.put({ ...server, picked })
    } else {
      // Off by default: out of the list, and into the off file too, so it stays off here if Settings later turns the
      // server on in every space.
      if (server.spaces.includes(spaceId)) saved.put({ ...server, spaces: server.spaces.filter((id) => id !== spaceId) })
      if (rest.length === off.length) setOff(spaceId, [...off, serverId])
    }
  }

  // Switches a server from a chat: a space's lead chat (or Home) for the whole space, a subagent for itself alone. Says
  // whether it was on before; undefined when the server is gone.
  const switchFrom = (chat: Chat, serverId: string, on: boolean) => {
    const server = store()?.server(serverId)
    if (!server) return undefined
    const spaceId = spaceOf(chat)
    if (!chat.parentId && spaceId !== undefined) {
      const before = onForSpace(server, spaceId)
      setForSpace(spaceId, serverId, on)
      return before
    }
    const off = offFor(chat.id)
    setOff(chat.id, on ? off.filter((id) => id !== serverId) : [...off, serverId])
    return !off.includes(serverId)
  }

  // A deleted space leaves the servers' own lists. (Its off file went with its folder.)
  const forgetSpace = (spaceId: string) => {
    const saved = store()
    for (const server of saved?.servers() ?? []) {
      if (server.spaces !== 'all' && server.spaces.includes(spaceId)) saved!.put({ ...server, spaces: server.spaces.filter((id) => id !== spaceId) })
      if (server.spaces === 'all' && server.picked?.includes(spaceId)) saved!.put({ ...server, picked: server.picked.filter((id) => id !== spaceId) })
    }
  }

  return { spaceOf, offFor, offIn, setOff, onForSpace, serversFor, switchable, setForSpace, switchFrom, forgetSpace }
}
