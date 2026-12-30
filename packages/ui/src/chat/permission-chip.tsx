// The composer's permission chip: the chat's permission profile (Always ask, Read only, Allow within space, Allow all,
// one of the user's own from Settings → Permissions, or Custom when its switches match none), and a menu that picks one
// for this chat.
// A profile is only a set of the permission switches: picking one has the core write its values onto the chat
// (chat.setProfile, core profiles.ts). Allow all still goes through the same danger confirm. A chat's switches are only
// rewritten when the user picks, so an old chat keeps exactly what it had (and reads Custom) until then.
import { useContext, useState } from 'react'
import {
  BUILT_IN_PROFILES,
  PERMISSION_DEFAULTS,
  PERMISSION_SWITCHES,
  profileOf,
  switchedOn,
  type ClientMessage,
  type PermissionProfile,
  type PermissionSwitch,
  type WorkFolder,
} from '@kothar/core/shared'
import { Button, showToast } from '../controls.tsx'
import { LineIcon } from '../line-icon.tsx'
import { Menu, TRIGGER_IDLE, type MenuEntry } from '../menu.tsx'
import { bindings, formatBinding, useBindings } from '../shortcuts.ts'
import { accessSummary, setAllowAll } from '../context-parts.tsx'
import { usePermissionMenuAsks } from '../panel-tab.ts'
import type { ChatView } from '../state.ts'
import { PermissionViewContext } from './waiting-card.ts'

export const CUSTOM = { name: 'Custom', about: 'This chat’s switches match no profile. Pick one to use it; until then nothing changes.' }

/**
 * The one short line under each built-in profile in the shield's menu. The full rules (profileSummary's about) go in
 * the row's tooltip, so the menu reads as four choices, not a wall of text, and "Sandboxed." isn't said three times.
 */
export const PROFILE_LINES: Record<string, string> = {
  'always-ask': 'Asks before anything',
  'read-only': 'Reads freely, asks to change things',
  'allow-within-space': 'Works freely inside this space',
  'allow-all': 'No sandbox, never asks',
  custom: 'Matches no profile',
}

/** A user profile's short line: what runs without asking, at most a few words. The sandbox is in its tooltip. */
export function shortSwitchesLine(switches: Partial<Record<PermissionSwitch, boolean>>) {
  if (switches.allowAll) return PROFILE_LINES['allow-all']!
  const free = [
    switches.autoRunCommands && 'commands',
    (switches.autoRead || switches.autoReadInSpace) && 'reads',
    switches.autoFetch && 'web pages',
    switches.autoMcp && 'MCP tools',
  ].filter(Boolean)
  if (!free.length) return PROFILE_LINES['always-ask']!
  return `Free: ${free.join(', ')}`
}

/** The short line under a profile's name in the menu (PROFILE_LINES, or a user profile's switches in a few words). */
export function profileLine(id: string, custom: readonly PermissionProfile[] = []) {
  if (PROFILE_LINES[id]) return PROFILE_LINES[id]!
  const profile = custom.find((p) => p.id === id)
  return profile ? shortSwitchesLine(profile.switches) : PROFILE_LINES.custom!
}

const NEVER_ASKS =
  'Some engines never ask before running a tool: there, only the sandbox and Allow all make a difference.'

type View = { chat: ChatView; above: ChatView[]; workFolder: WorkFolder }

/**
 * The chat's profile id, or 'custom': the one it was put on (or, with no switches of its own, its space's), else the
 * first profile its switches as they resolve match exactly, built in first.
 */
export function permissionProfile({ chat, above, workFolder }: View): string {
  const custom = workFolder.profiles ?? []
  const own = PERMISSION_SWITCHES.some((name) => chat[name] !== undefined)
  const picked = chat.profile ?? (own ? undefined : above.find((c) => c.profile)?.profile)
  if (picked && profileOf(picked, custom)) return picked
  const layers = [chat, ...above]
  if (switchedOn('allowAll', ...layers, workFolder)) return 'allow-all'
  const matches = (switches: Partial<Record<PermissionSwitch, boolean>>) =>
    // A switch added after a profile was saved counts at its default, as Settings shows it.
    PERMISSION_SWITCHES.every((name) => switchedOn(name, ...layers, workFolder) === (switches[name] ?? PERMISSION_DEFAULTS[name]))
  const match = [...BUILT_IN_PROFILES.filter((p) => p.id !== 'allow-all'), ...custom].find((p) => matches(p.switches))
  return match?.id ?? 'custom'
}

/** A profile's name and what it allows, in a line: a built-in's own words, or a user profile's switches summed up. */
function profileSummary(id: string, custom: readonly PermissionProfile[] = []) {
  if (id === 'custom') return CUSTOM
  const profile = profileOf(id, custom)
  if (!profile) return CUSTOM
  return { name: profile.name, about: 'about' in profile ? profile.about : switchesSummary(profile.switches, profile.sshHosts?.length ?? 0) }
}

/** What a set of switches lets run without asking, in a line. */
export function switchesSummary(switches: Partial<Record<PermissionSwitch, boolean>>, hosts = 0) {
  if (switches.allowAll) return 'No sandbox, and every request is approved without asking.'
  const free = [
    switches.autoRunCommands && (switches.autoNetworkCommands ? 'commands, network too' : 'commands'),
    switches.autoEnvCommands && switches.autoRunCommands && '.env files',
    switches.autoRead ? 'reads' : switches.autoReadInSpace && 'reads in the space',
    switches.autoFetch && 'web pages',
    switches.autoMcp && 'MCP tools',
    hosts > 0 && `${hosts} SSH host${hosts === 1 ? '' : 's'}`,
  ].filter(Boolean)
  const runs = free.length ? `Without asking: ${free.join(', ')}.` : 'Everything asks.'
  return `${runs} ${switches.editAnywhere ? 'Not sandboxed: edits outside ask.' : 'Sandboxed.'}`
}

/** What the Switch permissions key switches to: Read only from Always ask, Always ask from anything else. Never Allow all. */
const nextProfile = (profile: string) => (profile === 'always-ask' ? 'read-only' : 'always-ask')

type ChipProps = View & {
  disabled: boolean
  send: (m: ClientMessage) => void
  /** Opens Settings → Permissions with this profile picked ('custom': none in particular). */
  manage?: (profile: string) => void
}

/** Puts the chat on a profile; Allow all only after the danger confirm. */
export function chooseProfile(id: string, { chat, above, workFolder, send }: Omit<ChipProps, 'disabled'>) {
  const apply = () => send({ type: 'chat.setProfile', chatId: chat.id, profile: id })
  if (id !== 'allow-all') return apply()
  if (switchedOn('allowAll', chat, ...above, workFolder)) return
  void setAllowAll(true, `in ${chat.name}`, apply)
}

/**
 * Switches the chat to nextProfile, as the Switch permissions key (shortcuts.ts switchPermissions) does. By keyboard (byKey) a toast names the new
 * profile and the one it left, since nothing else but the chip's shield says so: Allow all is never switched off
 * silently. Its Undo puts the chat back on the profile it left (not through Allow all's confirm: it was already on).
 */
export function cycleProfile(props: Omit<ChipProps, 'disabled'>, byKey = false) {
  const custom = props.workFolder.profiles ?? []
  const was = permissionProfile(props)
  const next = nextProfile(was)
  chooseProfile(next, props)
  if (!byKey) return
  showToast(profileToast(profileSummary(next, custom).name, profileSummary(was, custom).name, was === 'custom' ? undefined : () => props.send({ type: 'chat.setProfile', chatId: props.chat.id, profile: was })))
}

/** The toast a keyboard switch of the chat's permissions shows: the new profile, the old one, and Undo when it can go back. */
const profileToast = (name: string, was: string, undo?: () => void) => ({
  message: `Permissions in this chat: ${name} (was ${was}), from the next message`,
  ...(undo && { action: { label: 'Undo', run: undo } }),
})

/**
 * The chip's hover hint: the profile and what it does, whose it is when the chat follows its space's, what agents may
 * do in a line (accessSummary), the key that switches (when it has one), and what it means for engines that never ask.
 */
export const chipHint = (profile: string, custom: readonly PermissionProfile[] = [], view?: View, keys = bindings().switchPermissions ?? null) => {
  const { name, about } = profileSummary(profile, custom)
  const from = view && inheritedFrom(view)
  const now = view ? ` Now: ${accessSummary([view.chat, ...view.above], view.workFolder).parts.join(' · ')}.` : ''
  const key = keys ? `${formatBinding(keys)} switches between Always ask and Read only. ` : ''
  return `Permissions in this chat: ${name}${from ? `, from ${from}` : ''}. ${about}${now} ${key}${NEVER_ASKS}`
}

// Switches that only let agents look (read files, fetch pages) without asking: they never change anything, so Read
// only doesn't tint the chip.
const LOOKING: readonly PermissionSwitch[] = ['autoRead', 'autoReadInSpace', 'autoFetch']

/**
 * Whether the chat lets agents change or run more without asking than a new space does (Settings' default profile,
 * else Always ask): a switch beyond looking is on here that the default has off. The chip is tinted only then, so a
 * looser chat stands out and a usual one stays quiet.
 */
export function looserThanDefault({ chat, above, workFolder }: View) {
  const custom = workFolder.profiles ?? []
  const base = profileOf(workFolder.defaultProfile ?? 'always-ask', custom)?.switches ?? {}
  return PERMISSION_SWITCHES.some(
    (name) => !LOOKING.includes(name) && switchedOn(name, chat, ...above, workFolder) && !(base[name] ?? PERMISSION_DEFAULTS[name]),
  )
}

/** The chip's hover hint: the profile's name, and whose it is when the chat follows its space's. The menu says the rest. */
const shortChipHint = (name: string, view: Pick<View, 'chat' | 'above'>) => {
  const from = inheritedFrom(view)
  return `Permissions: ${name}${from ? `, from ${from}` : ''}`
}

/** The space whose profile a chat with no switches of its own follows, if any. */
export function inheritedFrom({ chat, above }: Pick<View, 'chat' | 'above'>) {
  if (chat.profile || PERMISSION_SWITCHES.some((name) => chat[name] !== undefined)) return undefined
  return above.find((c) => c.profile)?.name
}

export function PermissionChip(props: ChipProps) {
  const { workFolder, disabled } = props
  const custom = workFolder.profiles ?? []
  const profile = permissionProfile(props)
  const { name: label } = profileSummary(profile, custom)
  const loose = profile === 'allow-all' || looserThanDefault(props)
  // A header chip asks for the menu (openPermissionMenu).
  const asks = usePermissionMenuAsks()
  const keys = useBindings().switchPermissions
  // The spaces it may message without asking (Always allow on the card): picking one asks again.
  const allowed = useContext(PermissionViewContext)?.chats.filter((c) => props.chat.mayMessage?.includes(c.id)) ?? []
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState(asks)
  if (seen !== asks) {
    setSeen(asks)
    if (!disabled) setOpen(true)
  }
  const row = (id: string): MenuEntry => {
    const { name, about } = profileSummary(id, custom)
    return {
      label: id === 'allow-all' && profile !== id ? `${name}…` : name,
      checked: profile === id,
      // One short line; the full rules wait in the row's tooltip.
      detail: profileLine(id, custom),
      hint: about,
      ...(id === 'allow-all' && { tone: 'warning' as const }),
      data: { 'data-permission-profile': id },
      run: () => chooseProfile(id, props),
    }
  }
  const items: MenuEntry[] = [
    { type: 'heading', label: 'This chat, from its next message', ...(keys && { keys }) },
    ...BUILT_IN_PROFILES.map((p) => row(p.id)),
    ...(custom.length ? [{ type: 'separator' } as const, { type: 'heading', label: 'Your profiles' } as const, ...custom.map((p) => row(p.id))] : []),
    ...(profile === 'custom'
      ? [{ label: CUSTOM.name, checked: true, detail: PROFILE_LINES.custom, disabled: CUSTOM.about, data: { 'data-permission-profile': 'custom' }, run: () => {} }]
      : []),
    ...(allowed.length ? [{ type: 'separator' } as const, { type: 'heading', label: 'May message without asking' } as const] : []),
    ...allowed.map((to) => ({
      label: to.name,
      checked: true,
      detail: 'Untick to be asked again',
      data: { 'data-may-message': to.id },
      run: () => {
        props.send({ type: 'chat.askBeforeMessaging', chatId: props.chat.id, to: to.id })
        showToast({ message: `Kothar asks again before ${props.chat.name} messages ${to.name}` })
      },
    })),
    ...(props.manage
      ? [{ type: 'separator' } as const, { label: 'Manage profiles…', data: { 'data-permission-profile': 'manage' }, run: () => props.manage?.(profile) }]
      : []),
  ]
  return (
    <Menu open={open} onOpenChange={setOpen} hint={shortChipHint(label, props)} disabled={disabled} align="end" side="top" wide items={items}>
      {/* Only the shield shows; its name is for screen readers and the hint. Amber only when looser than the default. */}
      <button
        type="button"
        aria-label={`Permissions: ${label}`}
        data-permission-chip={profile}
        data-loose={loose || undefined}
        data-warning-chip={profile === 'allow-all' || undefined}
        className={`grid size-26 shrink-0 place-items-center rounded transition-[background-color,color,box-shadow] disabled:cursor-default disabled:opacity-50 ${
          profile === 'allow-all'
            ? // Already amber-filled, so hover lays the ink wash over it (styles.css), as on the header's Allow all chip.
              'bg-warning-bg text-amber'
            : loose
              ? 'text-amber enabled:hover:bg-warning-bg data-[state=open]:bg-warning-bg'
              : TRIGGER_IDLE
        }`}
      >
        <ShieldIcon />
        <span className="sr-only">{label}</span>
      </button>
    </Menu>
  )
}

/** Above the message box when the chat's profile was deleted: it's on Always ask now, until dismissed or another is picked. */
export function ProfileNotice({ chat, send }: { chat: ChatView; send: (m: ClientMessage) => void }) {
  if (!chat.profileNotice) return null
  return (
    <div className="flex items-center gap-8 px-12 pb-4 text-sm text-amber" role="status" data-profile-notice>
      <span className="min-w-0 flex-1">{chat.profileNotice}</span>
      <Button variant="ghost" size="small" onClick={() => send({ type: 'chat.dismissProfileNotice', chatId: chat.id })}>
        OK
      </Button>
    </div>
  )
}

export function ShieldIcon() {
  return (
    <LineIcon className="shrink-0">
      <path d="M8 2.5l4.5 1.6v3.6c0 2.8-1.9 4.9-4.5 5.8-2.6-.9-4.5-3-4.5-5.8V4.1z" strokeWidth="1.4" strokeLinejoin="round" />
    </LineIcon>
  )
}
