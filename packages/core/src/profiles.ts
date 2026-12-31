// Permission profiles (Settings → Permissions → Profiles): named sets of every permission switch plus allowed SSH
// hosts. A profile is only a shortcut for the switches: putting a chat on one writes its values onto the chat as the
// chat's own, and remembers its id (ChatInfo.profile), so the permission rules (permissions.ts) are unchanged. When the
// user edits a profile, every chat on it takes the new values; when they delete one, its chats go to Always ask with a
// notice. A switch changed by hand drops the chat's profile. The user's profiles and the default live in settings.json
// as plain JSON. The default profile is also what every chat without switches of its own follows: picking it (or
// editing it) writes its values onto Settings' own switches and SSH hosts, the layer below every chat.
import type { Settings } from './settings-type.ts'
import { CUSTOM, profileMatching, profileSummary, switchesSummary } from './permission-words.ts'
import { checkSshHosts } from './ssh-hosts.ts'
import {
  BUILT_IN_PROFILES,
  isBuiltInProfile,
  PERMISSION_SWITCHES,
  profileOf,
  type ChatInfo,
  type PermissionProfile,
  type PermissionSwitch,
} from './shared.ts'

const MAX_PROFILES = 50
const MAX_NAME = 60

type Chat = { info: ChatInfo }

export type ProfilesDeps = {
  settings: Settings
  saveSettings: () => void
  /** Sends Settings (WorkFolder) again, now with the profiles. */
  settingsChanged: () => void
  chats: () => Iterable<Chat>
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
}

/** A list from the UI, checked: unique ids that aren't built in, a name each, a value for every switch. */
export function checkProfiles(raw: unknown): PermissionProfile[] {
  if (!Array.isArray(raw)) throw new Error('The profiles must be a list')
  if (raw.length > MAX_PROFILES) throw new Error(`At most ${MAX_PROFILES} profiles`)
  const ids = new Set<string>()
  const names = new Set<string>()
  return raw.map((entry: Partial<PermissionProfile> | null) => {
    const id = String(entry?.id ?? '').trim()
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || isBuiltInProfile(id) || ids.has(id)) throw new Error(`"${id}" can't be a profile's id`)
    ids.add(id)
    const name = String(entry?.name ?? '').trim()
    if (!name) throw new Error('A profile needs a name')
    if (name.length > MAX_NAME) throw new Error(`A profile's name is at most ${MAX_NAME} characters`)
    const key = name.toLowerCase()
    if (names.has(key) || BUILT_IN_PROFILES.some((p) => p.name.toLowerCase() === key)) throw new Error(`There's already a profile named ${name}`)
    names.add(key)
    const given = (entry?.switches ?? {}) as Partial<Record<PermissionSwitch, unknown>>
    const switches = Object.fromEntries(
      PERMISSION_SWITCHES.map((s) => {
        if (typeof given[s] !== 'boolean') throw new Error(`${name}: every switch needs On or Off`)
        return [s, given[s]]
      }),
    ) as Record<PermissionSwitch, boolean>
    const sshHosts = entry?.sshHosts === undefined ? [] : checkSshHosts(entry.sshHosts)
    return { id, name, switches, ...(sshHosts.length && { sshHosts }) }
  })
}

export function openProfiles({ settings, saveSettings, settingsChanged, chats, updateChat }: ProfilesDeps) {
  const custom = () => settings.permissionProfiles ?? []

  /** What putting a chat on a profile changes: its switches and SSH hosts as the chat's own, and the profile's id. */
  const changeFor = (id: string): Partial<ChatInfo> => {
    const profile = profileOf(id, custom())
    if (!profile) throw new Error(`There's no profile ${id}`)
    // Allow all sets only its own switch, and keeps the chat's SSH hosts for when it's turned off.
    const hosts = id === 'allow-all' ? {} : { sshHosts: 'sshHosts' in profile && profile.sshHosts?.length ? profile.sshHosts : undefined }
    return { ...profile.switches, ...hosts, profile: id, profileNotice: undefined }
  }

  /** Writes the profile's values onto Settings' switches and SSH hosts, which every chat without its own follows. */
  const applyDefaults = (id: string) => {
    const profile = profileOf(id, custom())
    if (!profile) return
    for (const name of PERMISSION_SWITCHES) {
      const value = profile.switches[name]
      if (value !== undefined) settings[name] = value
    }
    // Allow all keeps the SSH hosts for when it's turned off, as it does on a chat.
    if (id === 'allow-all') return
    const hosts = 'sshHosts' in profile ? profile.sshHosts : undefined
    if (hosts?.length) settings.sshHosts = hosts
    else delete settings.sshHosts
  }

  const setChatProfile = (chat: Chat, id: unknown) => updateChat(chat, changeFor(String(id ?? '')))

  const dismissNotice = (chat: Chat) => updateChat(chat, { profileNotice: undefined })

  const setProfiles = (raw: unknown) => {
    const next = checkProfiles(raw)
    const before = new Map(custom().map((p) => [p.id, p]))
    if (next.length) settings.permissionProfiles = next
    else delete settings.permissionProfiles
    const gone = [...before.values()].filter((p) => !next.some((n) => n.id === p.id))
    if (settings.defaultProfile && gone.some((p) => p.id === settings.defaultProfile)) delete settings.defaultProfile
    const defaultNow = settings.defaultProfile && next.find((p) => p.id === settings.defaultProfile)
    if (defaultNow && JSON.stringify(defaultNow) !== JSON.stringify(before.get(defaultNow.id))) applyDefaults(defaultNow.id)
    saveSettings()
    for (const chat of chats()) {
      const id = chat.info.profile
      if (id === undefined || isBuiltInProfile(id)) continue
      const deleted = gone.find((p) => p.id === id)
      if (deleted) {
        updateChat(chat, { ...changeFor('always-ask'), profileNotice: `${deleted.name} was deleted, so this chat is on Always ask now.` })
        continue
      }
      const now = next.find((p) => p.id === id)
      if (now && JSON.stringify(now) !== JSON.stringify(before.get(id))) updateChat(chat, changeFor(id))
    }
    settingsChanged()
  }

  const setDefault = (raw: unknown) => {
    if (raw === undefined || raw === null || raw === '') delete settings.defaultProfile
    else {
      const id = String(raw)
      if (!profileOf(id, custom())) throw new Error(`There's no profile ${id}`)
      settings.defaultProfile = id
      applyDefaults(id)
    }
    saveSettings()
    settingsChanged()
  }

  /** What a new space starts with: the default profile's values, if the user picked one and it's still there. */
  const forNewSpace = (): Partial<ChatInfo> => {
    const id = settings.defaultProfile
    if (!id || !profileOf(id, custom())) return {}
    const { profileNotice: _, ...change } = changeFor(id)
    return Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined))
  }

  /** The same in words, for the card a space is asked for on. With no default picked it follows Settings' switches. */
  const newSpaceWords = () => {
    const start = forNewSpace()
    const id = start.profile ?? profileMatching([settings], custom())
    return id === 'custom' ? { name: CUSTOM.name, about: switchesSummary(settings, settings.sshHosts?.length) } : profileSummary(id, custom())
  }

  return { setChatProfile, dismissNotice, setProfiles, setDefault, forNewSpace, newSpaceWords }
}
