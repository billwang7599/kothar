// The composer's permission chip: the chat's permission profile in a word or two (Always ask, Read only, Allow all,
// or Custom when its switches match none), read from the same permission switches the General tab shows, and a menu
// that picks a profile for this chat. There's no permission engine of its own: each profile is a set of switch values,
// and picking one sets the chat's switches as the General tab would (a value the chat would get anyway follows
// Settings or its space again). Allow all still goes through the same danger confirm. A chat's switches are only
// rewritten when the user picks a profile, so an old chat keeps exactly what it had (and reads Custom) until then.
import { DropdownMenu } from 'radix-ui'
import {
  PERMISSION_SWITCHES,
  switchedOn,
  type ClientMessage,
  type PermissionSwitch,
  type PermissionSwitches,
  type WorkFolder,
} from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { setAllowAll } from '../context-panel.tsx'
import { showPanelTab, showPermission } from '../panel-tab.ts'
import type { ChatView } from '../state.ts'

export type BuiltInProfile = 'always-ask' | 'read-only' | 'allow-all'
export type ProfileId = BuiltInProfile | 'custom'
type Values = Record<PermissionSwitch, boolean>

const ALL_OFF = Object.fromEntries(PERMISSION_SWITCHES.map((name) => [name, false])) as Values

/** Each built-in profile's switch values. Allow all's other switches are kept as they are, not used while it's on. */
export const BUILT_IN_PROFILES: Record<BuiltInProfile, { name: string; about: string; switches: Partial<Values> }> = {
  'always-ask': {
    name: 'Always ask',
    about: 'Every request asks you first: commands, reads outside the work folder, web pages. Sandboxed.',
    switches: ALL_OFF,
  },
  'read-only': {
    name: 'Read only',
    about: 'Reads, searches and web pages run without asking. Edits outside, commands and MCP tools ask. Sandboxed.',
    switches: { ...ALL_OFF, autoRead: true, autoFetch: true },
  },
  'allow-all': {
    name: 'Allow all',
    about: 'No sandbox, and every request is approved without asking, logins and keys included.',
    switches: { allowAll: true },
  },
}
export const BUILT_IN_ORDER: readonly BuiltInProfile[] = ['always-ask', 'read-only', 'allow-all']

export const CUSTOM = { name: 'Custom', about: 'This chat’s switches match no profile. Pick one to use it; until then nothing changes.' }

export const NEVER_ASKS =
  'Some engines, such as pi, never ask before running a tool: there, only the sandbox and Allow all make a difference.'

/** The chat's profile, from its switches as they resolve (the chat, the chats above it, then Settings). */
export function permissionProfile(layers: PermissionSwitches[], workFolder: WorkFolder): ProfileId {
  if (switchedOn('allowAll', ...layers, workFolder)) return 'allow-all'
  const matches = (id: BuiltInProfile) =>
    PERMISSION_SWITCHES.every((name) => switchedOn(name, ...layers, workFolder) === BUILT_IN_PROFILES[id].switches[name])
  return matches('always-ask') ? 'always-ask' : matches('read-only') ? 'read-only' : 'custom'
}

/**
 * The chat.setPermission messages that give a chat these switch values: each one set here, or cleared where the chat
 * would get that value anyway from the chats above it or Settings (as the General tab's rows do). Switches left out
 * are left alone.
 */
export function switchMessages(want: Partial<Values>, chat: ChatView, above: PermissionSwitches[], workFolder: WorkFolder) {
  const messages: Extract<ClientMessage, { type: 'chat.setPermission' }>[] = []
  for (const name of PERMISSION_SWITCHES) {
    if (want[name] === undefined) continue
    const next = want[name] === switchedOn(name, ...above, workFolder) ? undefined : want[name]
    if (chat[name] === next) continue
    messages.push({ type: 'chat.setPermission', chatId: chat.id, name, ...(next !== undefined && { enabled: next }) })
  }
  return messages
}

/** What Shift+Tab in the message box switches to: Read only from Always ask, Always ask from anything else. Never Allow all. */
export const nextProfile = (profile: ProfileId): BuiltInProfile => (profile === 'always-ask' ? 'read-only' : 'always-ask')

export type ChipProps = {
  chat: ChatView
  /** The chats above this one, nearest first, up to its space. */
  above: ChatView[]
  workFolder: WorkFolder
  disabled: boolean
  send: (m: ClientMessage) => void
}

/** Puts the chat on a built-in profile; Allow all only after the danger confirm. */
export function chooseProfile(id: BuiltInProfile, { chat, above, workFolder, send }: Omit<ChipProps, 'disabled'>) {
  const { switches } = BUILT_IN_PROFILES[id]
  if (id !== 'allow-all') return switchMessages(switches, chat, above, workFolder).forEach(send)
  if (switchedOn('allowAll', chat, ...above, workFolder)) return
  void setAllowAll(true, `in ${chat.name}`, () => switchMessages(switches, chat, above, workFolder).forEach(send))
}

/** Switches the chat to nextProfile, as Shift+Tab in the message box does. */
export const cycleProfile = (props: Omit<ChipProps, 'disabled'>) =>
  chooseProfile(nextProfile(permissionProfile([props.chat, ...props.above], props.workFolder)), props)

/** The chip's hover hint: the profile and what it does, the key that switches, and what it means for engines that never ask. */
export const chipHint = (profile: ProfileId) => {
  const { name, about } = profile === 'custom' ? CUSTOM : BUILT_IN_PROFILES[profile]
  return `Permissions in this chat: ${name}. ${about} Shift+Tab in the message box switches between Always ask and Read only. ${NEVER_ASKS}`
}

const ITEM =
  'flex min-h-26 cursor-default items-start gap-8 rounded-sm py-4 pr-12 pl-8 text-sm outline-none data-disabled:text-faint data-highlighted:bg-raised'

export function PermissionChip(props: ChipProps) {
  const { chat, above, workFolder, disabled } = props
  const profile = permissionProfile([chat, ...above], workFolder)
  const label = profile === 'custom' ? CUSTOM.name : BUILT_IN_PROFILES[profile].name
  const more = () => {
    showPanelTab('general')
    showPermission('first')
  }
  const row = (id: BuiltInProfile) => (
    <DropdownMenu.Item key={id} className={ITEM} data-permission-profile={id} onSelect={() => chooseProfile(id, props)}>
      <span className="w-12 shrink-0 pt-2 text-accent">{profile === id ? '✓' : ''}</span>
      <span className="flex min-w-0 flex-col">
        <span className={id === 'allow-all' ? 'text-amber' : ''}>
          {BUILT_IN_PROFILES[id].name}
          {id === 'allow-all' && profile !== id && '…'}
        </span>
        <span className="text-xs whitespace-normal text-muted">{BUILT_IN_PROFILES[id].about}</span>
      </span>
    </DropdownMenu.Item>
  )
  return (
    <DropdownMenu.Root modal={false}>
      <Hint text={chipHint(profile)}>
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <button
            type="button"
            aria-label={`Permissions: ${label}`}
            data-permission-chip={profile}
            className={`flex h-26 min-w-0 shrink-0 items-center gap-6 rounded border pr-6 pl-8 text-sm whitespace-nowrap transition-[background-color,border-color,color,box-shadow] disabled:cursor-default disabled:opacity-50 data-[state=open]:border-border @max-[480px]:pr-4 @max-[480px]:pl-5 ${
              profile === 'allow-all'
                ? 'border-transparent bg-warning-bg text-amber'
                : 'border-transparent text-muted enabled:hover:border-border enabled:hover:text-text enabled:hover:shadow-raised data-[state=open]:text-text'
            }`}
          >
            <ShieldIcon />
            <span className="truncate @max-[480px]:sr-only">{label}</span>
            <svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" aria-hidden="true" className="shrink-0 text-faint @max-[480px]:hidden">
              <path d="M1 1l4 4 4-4" strokeWidth="1.5" />
            </svg>
          </button>
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          side="top"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 flex max-w-[min(320px,calc(100vw-16px))] min-w-220 flex-col rounded-lg border bg-panel p-4 text-text shadow-floating outline-none"
        >
          <DropdownMenu.Label className="flex h-22 items-center justify-between gap-12 px-8 text-xs text-faint">
            <span>This chat, from its next message</span>
            <kbd className="font-sans">⇧⇥</kbd>
          </DropdownMenu.Label>
          {BUILT_IN_ORDER.map(row)}
          {profile === 'custom' && (
            <DropdownMenu.Item className={ITEM} disabled data-permission-profile="custom">
              <span className="w-12 shrink-0 pt-2 text-accent">✓</span>
              <span className="flex min-w-0 flex-col">
                <span>{CUSTOM.name}</span>
                <span className="text-xs whitespace-normal text-muted">{CUSTOM.about}</span>
              </span>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Separator className="my-4 h-px bg-border" />
          <DropdownMenu.Item className={ITEM} data-permission-profile="more" onSelect={more}>
            <span className="w-12 shrink-0" />
            Every switch…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function ShieldIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" className="shrink-0">
      <path d="M8 2.5l4.5 1.6v3.6c0 2.8-1.9 4.9-4.5 5.8-2.6-.9-4.5-3-4.5-5.8V4.1z" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  )
}
