// The composer's permission chip: the chat's permission profile (Always ask, Read only, Allow within space, Allow all,
// one of the user's own from Settings → Permissions, or Custom when its switches match none), and a menu that picks one
// for this chat.
// A profile is only a set of the permission switches: picking one has the core write its values onto the chat
// (chat.setProfile, core profiles.ts). Allow all still goes through the same danger confirm. A chat's switches are only
// rewritten when the user picks, so an old chat keeps exactly what it had (and reads Custom) until then.
import { useState } from 'react'
import { DropdownMenu } from 'radix-ui'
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
import { Button, Hint } from '../controls.tsx'
import { accessSummary, setAllowAll } from '../context-panel.tsx'
import { usePermissionMenuAsks } from '../panel-tab.ts'
import type { ChatView } from '../state.ts'

export const CUSTOM = { name: 'Custom', about: 'This chat’s switches match no profile. Pick one to use it; until then nothing changes.' }

export const NEVER_ASKS =
  'Some engines, such as pi, never ask before running a tool: there, only the sandbox and Allow all make a difference.'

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
export function profileSummary(id: string, custom: readonly PermissionProfile[] = []) {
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

/** What Shift+Tab in the message box switches to: Read only from Always ask, Always ask from anything else. Never Allow all. */
export const nextProfile = (profile: string) => (profile === 'always-ask' ? 'read-only' : 'always-ask')

export type ChipProps = View & {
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

/** Switches the chat to nextProfile, as Shift+Tab in the message box does. */
export const cycleProfile = (props: Omit<ChipProps, 'disabled'>) => chooseProfile(nextProfile(permissionProfile(props)), props)

/**
 * The chip's hover hint: the profile and what it does, whose it is when the chat follows its space's, what agents may
 * do in a line (as the Context tab's summary says), the key that switches, and what it means for engines that never ask.
 */
export const chipHint = (profile: string, custom: readonly PermissionProfile[] = [], view?: View) => {
  const { name, about } = profileSummary(profile, custom)
  const from = view && inheritedFrom(view)
  const now = view ? ` Now: ${accessSummary([view.chat, ...view.above], view.workFolder).parts.join(' · ')}.` : ''
  return (
    `Permissions in this chat: ${name}${from ? `, from ${from}` : ''}. ${about}${now} ` +
    `Shift+Tab in the message box switches between Always ask and Read only. ${NEVER_ASKS}`
  )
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
export const shortChipHint = (name: string, view: Pick<View, 'chat' | 'above'>) => {
  const from = inheritedFrom(view)
  return `Permissions: ${name}${from ? `, from ${from}` : ''}`
}

/** The space whose profile a chat with no switches of its own follows, if any. */
export function inheritedFrom({ chat, above }: Pick<View, 'chat' | 'above'>) {
  if (chat.profile || PERMISSION_SWITCHES.some((name) => chat[name] !== undefined)) return undefined
  return above.find((c) => c.profile)?.name
}

const ITEM =
  'flex min-h-26 cursor-default items-start gap-8 rounded-sm py-4 pr-12 pl-8 text-sm outline-none data-disabled:text-faint data-highlighted:bg-raised'

export function PermissionChip(props: ChipProps) {
  const { workFolder, disabled } = props
  const custom = workFolder.profiles ?? []
  const profile = permissionProfile(props)
  const { name: label } = profileSummary(profile, custom)
  const loose = profile === 'allow-all' || looserThanDefault(props)
  // A header chip or the Context summary's Change… asks for the menu (openPermissionMenu).
  const asks = usePermissionMenuAsks()
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState(asks)
  if (seen !== asks) {
    setSeen(asks)
    if (!disabled) setOpen(true)
  }
  const row = (id: string) => {
    const { name, about } = profileSummary(id, custom)
    return (
      <DropdownMenu.Item key={id} className={ITEM} data-permission-profile={id} onSelect={() => chooseProfile(id, props)}>
        <span className="w-12 shrink-0 pt-2 text-accent">{profile === id ? '✓' : ''}</span>
        <span className="flex min-w-0 flex-col">
          <span className={`truncate ${id === 'allow-all' ? 'text-amber' : ''}`}>
            {name}
            {id === 'allow-all' && profile !== id && '…'}
          </span>
          <span className="text-xs whitespace-normal text-muted">{about}</span>
        </span>
      </DropdownMenu.Item>
    )
  }
  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Hint text={!open && shortChipHint(label, props)}>
        <DropdownMenu.Trigger asChild disabled={disabled}>
          {/* Only the shield shows; its name is for screen readers and the hint. Amber only when looser than the default. */}
          <button
            type="button"
            aria-label={`Permissions: ${label}`}
            data-permission-chip={profile}
            data-loose={loose || undefined}
            className={`grid size-26 shrink-0 place-items-center rounded transition-[background-color,color] disabled:cursor-default disabled:opacity-50 ${
              profile === 'allow-all'
                ? 'bg-warning-bg text-amber'
                : loose
                  ? 'text-amber enabled:hover:bg-warning-bg data-[state=open]:bg-warning-bg'
                  : 'text-muted enabled:hover:bg-raised enabled:hover:text-text data-[state=open]:bg-raised data-[state=open]:text-text'
            }`}
          >
            <ShieldIcon />
            <span className="sr-only">{label}</span>
          </button>
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          side="top"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 flex max-h-[min(520px,calc(100vh-120px))] max-w-[min(320px,calc(100vw-16px))] min-w-220 flex-col overflow-y-auto rounded-lg border bg-panel p-4 text-text shadow-floating outline-none"
        >
          <DropdownMenu.Label className="flex h-22 items-center justify-between gap-12 px-8 text-xs text-faint">
            <span>This chat, from its next message</span>
            <kbd className="font-sans">⇧⇥</kbd>
          </DropdownMenu.Label>
          {BUILT_IN_PROFILES.map((p) => row(p.id))}
          {custom.length > 0 && (
            <>
              <DropdownMenu.Separator className="my-4 h-px bg-border" />
              <DropdownMenu.Label className="flex h-22 items-center px-8 text-xs text-faint">Your profiles</DropdownMenu.Label>
              {custom.map((p) => row(p.id))}
            </>
          )}
          {profile === 'custom' && (
            <DropdownMenu.Item className={ITEM} disabled data-permission-profile="custom">
              <span className="w-12 shrink-0 pt-2 text-accent">✓</span>
              <span className="flex min-w-0 flex-col">
                <span>{CUSTOM.name}</span>
                <span className="text-xs whitespace-normal text-muted">{CUSTOM.about}</span>
              </span>
            </DropdownMenu.Item>
          )}
          {props.manage && (
            <>
              <DropdownMenu.Separator className="my-4 h-px bg-border" />
              <DropdownMenu.Item className={ITEM} data-permission-profile="manage" onSelect={() => props.manage?.(profile)}>
                <span className="w-12 shrink-0" />
                Manage profiles…
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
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

function ShieldIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" className="shrink-0">
      <path d="M8 2.5l4.5 1.6v3.6c0 2.8-1.9 4.9-4.5 5.8-2.6-.9-4.5-3-4.5-5.8V4.1z" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  )
}
