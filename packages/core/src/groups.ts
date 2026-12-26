import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { Chat } from './chat.ts'
import { checkNotUnread, copyAside, isUnread, readSavedText, setAside } from './damaged-file.ts'
import { writeFileAtomic } from './util.ts'
import { bySpaceOrder, MAX_GROUP_NAME, type ChatInfo, type CoreMessage, type SpaceGroup } from './shared.ts'

// Space groups: named folders the user sorts spaces into in the sidebar. Purely visual: a group changes no space's
// context, folders, instructions, memory or work folder. The groups and their order are `<garage>/groups.json`
// ({ "groups": [{ "id", "name" }] }, top to bottom); which group a space is in is its own `group` in chat.json, so a
// space keeps its group while pinned or archived and goes back into it after.

export const GROUPS_FILE = 'groups.json'

const isGroup = (value: unknown): value is SpaceGroup =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SpaceGroup).id === 'string' &&
  /^[a-z0-9]{1,32}$/.test((value as SpaceGroup).id) &&
  typeof (value as SpaceGroup).name === 'string' &&
  (value as SpaceGroup).name.trim() !== ''

/** The groups in a groups.json, in order. A missing or broken file has none; bad or repeated entries are skipped. */
export const parseGroups = (text: string | undefined): SpaceGroup[] => readGroups(text)?.groups ?? []

// The groups in a groups.json, and whether it holds entries that aren't one; undefined when there's text but it isn't a
// groups file (damaged).
function readGroups(text: string | undefined): { groups: SpaceGroup[]; partly: boolean } | undefined {
  if (!text) return { groups: [], partly: false }
  try {
    const parsed: unknown = JSON.parse(text)
    const list = Array.isArray(parsed) ? parsed : (parsed as { groups?: unknown })?.groups
    if (!Array.isArray(list)) return undefined
    const seen = new Set<string>()
    const groups = list.filter(isGroup).flatMap((g) => {
      if (seen.has(g.id)) return []
      seen.add(g.id)
      return [{ id: g.id, name: g.name.trim().slice(0, MAX_GROUP_NAME) }]
    })
    return { groups, partly: groups.length < list.length }
  } catch {
    return undefined
  }
}

// What a group rebuilt from a damaged groups.json is called until the user renames it.
export const RESTORED_GROUP = 'Restored group'

function groupName(name: unknown): string {
  const text = typeof name === 'string' ? name.trim() : ''
  if (!text) throw new Error('A group needs a name')
  if (text.length > MAX_GROUP_NAME) throw new Error(`Group names are at most ${MAX_GROUP_NAME} characters`)
  return text
}

export function openGroups({ garage, broadcast, now = () => new Date() }: { garage: string; broadcast: (message: CoreMessage) => void; now?: () => Date }) {
  const file = join(garage, GROUPS_FILE)
  const saved = readSavedText(file)
  const text = saved.is === 'read' ? saved.text : undefined
  // A groups.json that's there but empty (a power cut before an older version's save reached the disk) holds nothing
  // to keep, but its groups are gone all the same: rebuild brings back the ones spaces still name. No file is no groups.
  const empty = text !== undefined && text.trim() === ''
  const read = readGroups(empty ? '' : text)
  let groups = read?.groups ?? []
  // Some entries aren't groups: the file is copied aside before the first save leaves them out for good.
  let partly = read?.partly ?? false
  // A groups.json that won't read (a disk error, a sync tool, a hand edit) is kept aside, never over one kept earlier,
  // rather than written over by the next change; rebuild then brings back the groups spaces still name.
  // One that can't be read just now is left alone: its groups come back in memory only, and changing them is refused.
  let damaged = empty || partly || saved.is === 'unreadable'
  if (!read) {
    // Left where it is if it can't be moved; the groups the spaces name still come back.
    setAside(file, now())
    damaged = true
  }

  // Flushed to disk before it replaces the old file. A save that fails throws and changes nothing, in memory or on disk.
  const save = (next: SpaceGroup[]) => {
    checkNotUnread(file)
    if (partly && existsSync(file)) copyAside(file, now())
    partly = false
    writeFileAtomic(file, JSON.stringify({ groups: next }, null, 2) + '\n')
    groups = next
    broadcast({ type: 'groups.updated', groups })
  }
  const find = (id: unknown) => {
    const group = groups.find((g) => g.id === id)
    if (!group) throw new Error('No such group')
    return group
  }

  return {
    list: (): SpaceGroup[] => groups,
    /**
     * After a damaged or unread groups.json: a group, called RESTORED_GROUP for the user to rename, for each id spaces
     * still name, in sidebar order, so the spaces stay grouped together. Does nothing when the file read fine.
     */
    rebuild(chats: ChatInfo[]) {
      if (!damaged) return
      const named = chats.filter((info) => !info.parentId && !info.extension).sort(bySpaceOrder).map((info) => info.group)
      const missing = [...new Set(named)].filter((id): id is string => typeof id === 'string' && /^[a-z0-9]{1,32}$/.test(id) && !groups.some((g) => g.id === id))
      if (missing.length) {
        const next = [...groups, ...missing.map((id, i) => ({ id, name: i ? `${RESTORED_GROUP} ${i + 1}` : RESTORED_GROUP }))]
        try {
          if (isUnread(file)) groups = next
          else save(next)
        } catch {
          // Can't be written now (it runs at startup, which mustn't stop for it); the spaces keep the ids they name.
          return
        }
      }
      damaged = false
    },
    /** What to tell the user while groups.json can't be read, or undefined. */
    problem: () =>
      isUnread(file)
        ? `Kothar can't read the names of your space groups just now, so it left ${file} as it is. They come back the next time Kothar starts and can read it.`
        : undefined,
    has: (id: string | undefined) => id !== undefined && groups.some((g) => g.id === id),

    /** Adds a group at `index` (else at the bottom) and returns it. id: a deleted group's, to bring it back. */
    create(name: unknown, { id, index }: { id?: unknown; index?: unknown } = {}): SpaceGroup {
      const taken = groups.map((g) => g.id)
      const reused = typeof id === 'string' && /^[a-z0-9]{1,32}$/.test(id) && !taken.includes(id) ? id : undefined
      const group = { id: reused ?? newId(taken), name: groupName(name) }
      const at = typeof index === 'number' && Number.isInteger(index) ? Math.max(0, Math.min(index, groups.length)) : groups.length
      save([...groups.slice(0, at), group, ...groups.slice(at)])
      return group
    },

    rename(id: unknown, name: unknown) {
      const group = find(id)
      const text = groupName(name)
      if (text !== group.name) save(groups.map((g) => (g.id === group.id ? { ...g, name: text } : g)))
    },

    /** Moves a group to `index` among the groups. */
    move(id: unknown, index: unknown) {
      const group = find(id)
      if (typeof index !== 'number' || !Number.isInteger(index)) throw new Error('The place to move to must be a number')
      const rest = groups.filter((g) => g.id !== group.id)
      rest.splice(Math.max(0, Math.min(index, rest.length)), 0, group)
      if (rest.some((g, i) => g.id !== groups[i]!.id)) save(rest)
    },

    /** Removes a group; the caller takes its spaces out of it. */
    remove(id: unknown): SpaceGroup {
      const group = find(id)
      save(groups.filter((g) => g.id !== group.id))
      return group
    },
  }
}

export type Groups = ReturnType<typeof openGroups>

function newId(taken: string[]): string {
  for (;;) {
    const id = randomBytes(4).toString('hex')
    if (!taken.includes(id)) return id
  }
}

type GroupActionDeps = {
  groups: Groups
  chats: Map<string, Chat>
  chatFor: (chatId: string) => Chat
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  moveChat: (chat: Chat, pinned: boolean, index: unknown, group?: unknown) => void
  /** Milliseconds now; a test's clock. */
  now?: () => number
}

// How long after a group is made for a space that the same request again (a second window, a double press that got
// through) means that group rather than a second one of the same name.
const REPEAT_MS = 2000

/** What undoing Delete group sends back: the group's id, its place among the groups, and its spaces in order. */
export type GroupRestore = { id?: unknown; index?: unknown; chatIds?: unknown[] }

const isMovable = (info: ChatInfo) => !info.extension && !info.parentId && !info.archived

/** What the sidebar asks of groups, with the spaces they hold. */
export function openGroupActions({ groups, chats, chatFor, updateChat, moveChat, now = Date.now }: GroupActionDeps) {
  // When each group was made for a space by create, for telling a repeat from a second group made on purpose.
  const madeAt = new Map<string, number>()
  // The group a repeat of this create means, if it is one: Undo of a delete pressed again (that group is already back
  // under its id and name), or the same name for a space that went into a group of that name a moment ago. Otherwise
  // a group of the same name is a new one, as the user asked.
  const repeatOf = (name: unknown, chat: Chat | undefined, restore: GroupRestore | undefined) => {
    const text = typeof name === 'string' ? name.trim() : ''
    const same = (id: unknown) => groups.list().find((g) => g.id === id && g.name === text)
    if (restore?.id !== undefined) return same(restore.id)
    const group = chat && same(chat.info.group)
    return group && now() - (madeAt.get(group.id) ?? -Infinity) < REPEAT_MS ? group : undefined
  }
  return {
    /** A new group at the bottom; with chatId, that space goes in (at the end of it; a pinned one stays in Pinned). */
    create(name: unknown, chatId?: unknown, restore?: GroupRestore) {
      const chat = chatId === undefined ? undefined : chatFor(String(chatId))
      if (chat && !isMovable(chat.info)) throw new Error('Only active spaces can go in a group')
      const repeat = repeatOf(name, chat, restore)
      if (repeat) return repeat
      const group = groups.create(name, restore ?? {})
      if (chat) madeAt.set(group.id, now())
      const members = [...(chat ? [chat] : []), ...(restore?.chatIds ?? []).flatMap((id) => chats.get(String(id)) ?? [])]
      for (const member of members) {
        if (member.info.parentId || member.info.extension) continue
        if (member.info.pinned || member.info.archived) updateChat(member, { group: group.id })
        else moveChat(member, false, Number.MAX_SAFE_INTEGER, group.id)
      }
      return group
    },

    /** Removes a group. Its spaces stay, below the ungrouped ones in the order they had in the group. */
    remove(id: unknown) {
      const group = groups.remove(id)
      madeAt.delete(group.id)
      const spaces = [...chats.values()].filter((c) => c.info.group === group.id)
      const placed = [...chats.values()]
        .map((c) => c.info)
        .filter((c) => isMovable(c) && !c.pinned && !groups.has(c.group) && c.group !== group.id)
      let next = Math.max(-1, ...placed.map((c) => c.order ?? -1)) + 1
      for (const chat of spaces.sort((a, b) => bySpaceOrder(a.info, b.info))) {
        const loose = chat.info.pinned || chat.info.archived || chat.info.order === undefined
        updateChat(chat, loose ? { group: undefined } : { group: undefined, order: next++ })
      }
    },
  }
}

export type GroupActions = ReturnType<typeof openGroupActions>
