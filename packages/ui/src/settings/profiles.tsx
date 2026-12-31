// Settings → Permissions, profile first: the one new spaces start on, which every chat without switches of its own
// follows too (the core writes its values onto Settings' switches). Picking one sets it, with an Undo; each row's
// Customize opens its switches in place. A profile is a set of every permission switch plus allowed SSH hosts; the core
// keeps the user's in settings.json and puts chats on them (core profiles.ts). The four built-in ones never change:
// changing a switch on one saves a copy named Custom, which takes its place if it was the one picked. Settings whose
// switches match no profile, from before profiles or edited elsewhere, show as Custom (your current switches) and are
// edited in place, so nothing is lost.
import { useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import {
  BUILT_IN_PROFILES,
  PERMISSION_DEFAULTS,
  PERMISSION_SWITCHES,
  profileOf,
  sshHostsOf,
  switchedOn,
  type ClientMessage,
  type PermissionProfile,
  type PermissionSwitch,
  type SshHost,
  type WorkFolder,
} from '@kothar/core/shared'
import { ALLOW_ALL_ON, FOLDED_SWITCHES, PERMISSIONS, setAllowAll } from '../context-panel.tsx'
import { Button, CHAT_NOUN, Chevron, confirm, Hint, showToast, Switch } from '../controls.tsx'
import { SshHostsEditor } from '../ssh-hosts.tsx'
import { switchesSummary } from '@kothar/core/permission-words'
import { ShieldIcon } from '../chat/permission-chip.tsx'
import { Advanced, Section, SettingRow, useGlide } from './rows.tsx'
import { ANCHORS, REVEAL_EVENT, revealSetting, settingAnchor } from './search.ts'
import { FOR_COMMANDS, shownSwitches } from './search-index.ts'

/** The pseudo profile for Settings' own switches when they match no profile. */
export const CURRENT = 'current'
const CURRENT_ABOUT = 'Your own mix. Changes apply as you make them.'

export const PROFILES_TITLE = `New ${CHAT_NOUN.many} start on`
export const PROFILES_HINT = `Also used by any ${CHAT_NOUN.one} you haven’t set yourself.`
const PROFILES_MORE =
  `Set a ${CHAT_NOUN.one} yourself from the shield in its message box: it then keeps its own, whatever you pick here. Editing a profile updates every ${CHAT_NOUN.one} on it.`
export const BUILT_IN_HINT = 'Changing a switch makes your own copy, named Custom.'
const OWN_HINT = `Changes apply to every ${CHAT_NOUN.one} on it.`
const NEW_PROFILE_HINT = 'A set of permissions of your own. It starts as a copy of Always ask.'

type Props = { workFolder: WorkFolder; connected: boolean; send: (m: ClientMessage) => void }

/** A profile as this page shows it: every switch filled in, built in or not. */
type Entry = { id: string; name: string; builtIn: boolean; about: string; switches: Record<PermissionSwitch, boolean>; sshHosts?: SshHost[] }

const newId = (taken: readonly PermissionProfile[]) => {
  let id = ''
  do id = `p-${Math.random().toString(36).slice(2, 8)}`
  while (taken.some((p) => p.id === id))
  return id
}

/** A name not taken yet: the base, else "base 2", "base 3"… */
export function freeName(base: string, taken: readonly { name: string }[]) {
  const names = new Set([...taken, ...BUILT_IN_PROFILES].map((p) => p.name.toLowerCase()))
  if (!names.has(base.toLowerCase())) return base
  let n = 2
  while (names.has(`${base} ${n}`.toLowerCase())) n++
  return `${base} ${n}`
}

/** Every switch, from a profile that may set only some (Allow all): the others at their defaults. */
const fullSwitches = (switches: Partial<Record<PermissionSwitch, boolean>>) =>
  Object.fromEntries(PERMISSION_SWITCHES.map((name) => [name, switches[name] ?? PERMISSION_DEFAULTS[name]])) as Record<PermissionSwitch, boolean>

const sameHosts = (a: readonly SshHost[] = [], b: readonly SshHost[] = []) => JSON.stringify(a) === JSON.stringify(b)

/** The built-in profiles, then the user's, then Custom (Settings' own switches) when those match none of them. */
export function profileEntries(workFolder: WorkFolder): { entries: Entry[]; defaultId: string } {
  const custom = workFolder.profiles ?? []
  const entries: Entry[] = [
    ...BUILT_IN_PROFILES.map((p) => ({ id: p.id, name: p.name, builtIn: true, about: p.about, switches: fullSwitches(p.switches) })),
    // Saved before a switch was added, a profile lacks it: it shows (and saves) at the default.
    ...custom.map((p) => ({ ...p, builtIn: false, about: switchesSummary(p.switches, p.sshHosts?.length ?? 0), switches: fullSwitches(p.switches) })),
  ]
  const current = Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, switchedOn(s, workFolder)])) as Record<PermissionSwitch, boolean>
  const hosts = sshHostsOf(workFolder)
  const matches = (e: Entry) => {
    // Allow all sets only its own switch and keeps the rest (and the SSH hosts) for when it's off.
    if (e.id === 'allow-all') return current.allowAll
    return PERMISSION_SWITCHES.every((s) => e.switches[s] === current[s]) && sameHosts(e.sshHosts, hosts)
  }
  const picked = entries.find((e) => e.id === workFolder.defaultProfile)
  const match = picked && matches(picked) ? picked : entries.find(matches)
  if (match) return { entries, defaultId: match.id }
  const about = `${CURRENT_ABOUT} ${switchesSummary(current, hosts.length)}`
  return {
    entries: [...entries, { id: CURRENT, name: 'Custom', builtIn: false, about, switches: current, ...(hosts.length && { sshHosts: hosts }) }],
    defaultId: CURRENT,
  }
}

/**
 * What puts Settings back as they are now after a pick: the default as it was (maybe none), then every switch and the SSH
 * hosts that alone wouldn't restore, as when they matched no profile, or were kept under Allow all.
 */
export function undoPick(workFolder: WorkFolder, picked: Entry): ClientMessage[] {
  const custom = workFolder.profiles ?? []
  const was = profileOf(workFolder.defaultProfile ?? '', custom)
  const hosts = sshHostsOf(workFolder)
  // Allow all sets only its own switch, and keeps the rest and the SSH hosts (core profiles.ts applyDefaults).
  const set = (id: string, switches: Partial<Record<PermissionSwitch, boolean>>) => (id === 'allow-all' ? { allowAll: true } : switches)
  const wasHosts = was && 'sshHosts' in was ? was.sshHosts : undefined
  const left = {
    ...set(picked.id, picked.switches),
    ...(was && set(was.id, was.switches)),
  } as Partial<Record<PermissionSwitch, boolean>>
  const hostsLeft = was && was.id !== 'allow-all' ? wasHosts : picked.id === 'allow-all' ? hosts : picked.sshHosts
  return [
    { type: 'profiles.setDefault', ...(was && { profile: was.id }) },
    ...PERMISSION_SWITCHES.flatMap((name): ClientMessage[] => {
      const before = switchedOn(name, workFolder)
      return left[name] === undefined || left[name] === before ? [] : [{ type: 'permission.setDefault', name, enabled: before }]
    }),
    ...(sameHosts(hostsLeft, hosts) ? [] : [{ type: 'permission.setSshHosts', hosts } as const]),
  ]
}

/** Settings → Permissions: the profiles, what the page shows after them (children), then New profile under More. */
export function ProfilesSection({ workFolder, connected, send, children }: Props & { children?: ReactNode }) {
  const custom = workFolder.profiles ?? []
  const { entries, defaultId } = profileEntries(workFolder)
  // The one whose switches show, if any.
  const [customizing, setCustomizing] = useState<string>()
  const save = (profiles: PermissionProfile[]) => send({ type: 'profiles.set', profiles })
  const makeDefault = (id: string) => send({ type: 'profiles.setDefault', profile: id })

  /** Saves a new profile made from another, opens it, and makes it the default when the one it came from was. */
  const saveCopy = (from: Entry, name: string, change: Partial<Pick<Entry, 'switches' | 'sshHosts'>> = {}) => {
    const sshHosts = 'sshHosts' in change ? change.sshHosts : from.sshHosts
    const copy: PermissionProfile = { id: newId(custom), name: freeName(name, custom), switches: change.switches ?? from.switches, ...(sshHosts?.length && { sshHosts }) }
    save([...custom, copy])
    if (from.id === defaultId) makeDefault(copy.id)
    // Its row comes with the core's answer: shown then, with its switches open.
    setCustomizing(copy.id)
    revealSetting(settingAnchor('profile', copy.id))
  }

  /** Changes a profile: a built-in one becomes a Custom copy, Settings' own switches change in place. */
  const change = (entry: Entry, next: Partial<Pick<Entry, 'switches' | 'sshHosts'>>) => {
    if (entry.builtIn) return saveCopy(entry, 'Custom', next)
    if (entry.id === CURRENT) {
      if (next.switches)
        for (const s of PERMISSION_SWITCHES)
          if (next.switches[s] !== entry.switches[s]) send({ type: 'permission.setDefault', name: s, enabled: next.switches[s] })
      if ('sshHosts' in next) send({ type: 'permission.setSshHosts', hosts: next.sshHosts ?? [] })
      return
    }
    save(
      custom.map((p) => {
        if (p.id !== entry.id) return p
        const sshHosts = 'sshHosts' in next ? next.sshHosts : p.sshHosts
        const { sshHosts: _, ...rest } = p
        return { ...rest, switches: next.switches ?? p.switches, ...(sshHosts?.length && { sshHosts }) }
      }),
    )
  }

  const setSwitch = (entry: Entry, name: PermissionSwitch, on: boolean) => {
    const apply = () => change(entry, { switches: { ...entry.switches, [name]: on } })
    if (name !== 'allowAll' || !on) return apply()
    const scope = entry.id === defaultId ? `for every ${CHAT_NOUN.one} and subagent` : `for every ${CHAT_NOUN.one} on ${entry.builtIn ? 'the copy' : entry.name}`
    void setAllowAll(true, scope, apply)
  }

  const pick = (entry: Entry) => {
    if (entry.id === defaultId) return
    const apply = () => {
      const back = undoPick(workFolder, entry)
      makeDefault(entry.id)
      // Back isn't asked about, even to Allow all: it was already on.
      showToast({ message: `${PROFILES_TITLE} ${entry.name}`, action: { label: 'Undo', run: () => back.forEach(send) } })
    }
    if (!entry.switches.allowAll) return apply()
    void setAllowAll(true, `in new ${CHAT_NOUN.many}, and any you haven’t set yourself`, apply)
  }

  const rename = (entry: Entry, name: string) => save(custom.map((p) => (p.id === entry.id ? { ...p, name } : p)))

  const remove = async (entry: Entry) => {
    const body = `${CHAT_NOUN.many[0]!.toUpperCase()}${CHAT_NOUN.many.slice(1)} on it move to Always ask, and say so above their message box.`
    if (!(await confirm({ text: `Delete ${entry.name}?`, body, ok: 'Delete', danger: true }))) return
    save(custom.filter((p) => p.id !== entry.id))
    setCustomizing(undefined)
  }

  return (
    <>
      <Section id={ANCHORS.profiles} title={PROFILES_TITLE} hint={PROFILES_HINT} more={PROFILES_MORE}>
        <div id={ANCHORS.defaultProfile} role="radiogroup" aria-label={PROFILES_TITLE} className="flex scroll-mt-12 flex-col py-4">
          {entries.map((entry) => {
            const isDefault = entry.id === defaultId
            const open = entry.id === customizing
            return (
              <ProfileRow
                key={entry.id}
                entry={entry}
                isDefault={isDefault}
                open={open}
                connected={connected}
                pick={() => pick(entry)}
                show={(on) => setCustomizing((now) => (on ? entry.id : now === entry.id ? undefined : now))}
              >
                {/* The default's is always there, hidden while shut: search and links to a switch lead to it. */}
                {(open || isDefault) && (
                  <ProfileDetail
                    entry={entry}
                    custom={custom}
                    linked={isDefault}
                    connected={connected}
                    setSwitch={(name, on) => setSwitch(entry, name, on)}
                    setHosts={(hosts) => change(entry, { sshHosts: hosts.length ? hosts : undefined })}
                    duplicate={() => saveCopy(entry, entry.id === CURRENT ? 'Custom' : `${entry.name} copy`)}
                    rename={(name) => rename(entry, name)}
                    remove={() => void remove(entry)}
                  />
                )}
              </ProfileRow>
            )
          })}
        </div>
      </Section>
      {children}
      <Advanced page="permissions">
        <Section>
          <SettingRow id={ANCHORS.newProfile} name="Your own profile" hint={NEW_PROFILE_HINT}>
            <Button disabled={!connected} onClick={() => saveCopy({ ...entries[0]!, id: '' }, 'New profile')}>
              New profile
            </Button>
          </SettingRow>
        </Section>
      </Advanced>
    </>
  )
}

type RowProps = { entry: Entry; isDefault: boolean; open: boolean; connected: boolean; pick: () => void; show: (open: boolean) => void; children: ReactNode }

/**
 * One profile: its name and what it allows in a line, which picks it, and Customize, which opens its switches under it.
 * A link or search to it, or to one of its switches, opens those and never picks it.
 */
function ProfileRow({ entry, isDefault, open, connected, pick, show, children }: RowProps) {
  const panel = `${settingAnchor('profile', entry.id)}-switches`
  const box = useRef<HTMLDivElement>(null)
  const { closing, toggle } = useGlide()
  const shown = open && !closing
  const reveals = (el: HTMLDivElement | null) => {
    // At once: revealSetting scrolls to what it found right after.
    const reveal = () => flushSync(() => show(true))
    el?.addEventListener(REVEAL_EVENT, reveal)
    return () => el?.removeEventListener(REVEAL_EVENT, reveal)
  }
  return (
    <div ref={reveals} className="flex flex-col not-first:mt-2">
      <div className="flex flex-wrap items-center justify-end gap-x-8">
        {/* The room is the box's, not the button's: on a phone every button has a width of its own (styles.css). */}
        <span className="flex min-w-[min(240px,100%)] flex-1">
          <button
            type="button"
            role="radio"
            aria-checked={isDefault}
            id={settingAnchor('profile', entry.id)}
            data-profile={entry.id}
            disabled={!connected}
            onClick={pick}
            className={`flex min-w-0 flex-1 scroll-mt-12 items-start gap-8 rounded-sm px-8 py-8 text-left transition-[background-color,box-shadow] enabled:hover:bg-hover ${isDefault ? 'bg-raised shadow-raised' : ''}`}
          >
            <span className={`mt-4 flex size-12 shrink-0 items-center justify-center rounded-full border ${isDefault ? 'border-accent' : 'border-muted'}`} aria-hidden="true">
              {isDefault && <span className="size-6 rounded-full bg-accent" />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="flex items-center gap-6">
                {entry.name}
                {/* The amber shield the message box shows for it, not an amber name: on a picked or hovered row that was too faint. */}
                {entry.switches.allowAll && (
                  <span className="shrink-0 text-amber" data-loose-profile>
                    <ShieldIcon />
                  </span>
                )}
              </span>
              <span className="text-sm text-muted">{entry.about}</span>
            </span>
          </button>
        </span>
        {/* py-6 is a finger's room (44 px) once the button is on a line between two profiles. */}
        <span className="group py-6" data-customize={entry.id} data-open={shown || undefined}>
          <Button variant="ghost" size="small" aria-label={`Customize ${entry.name}`} aria-expanded={shown} aria-controls={open ? panel : undefined} onClick={() => toggle(box.current!, open, (on) => flushSync(() => show(on)))}>
            <span className="flex items-center gap-6">
              Customize
              <Chevron />
            </span>
          </Button>
        </span>
      </div>
      <div ref={box} id={panel} hidden={!open} className="pl-28" data-profile-switches={entry.id}>
        {children}
      </div>
    </div>
  )
}

type DetailProps = {
  entry: Entry
  custom: readonly PermissionProfile[]
  /** Whether its rows carry the anchors links and search use: only the default's do, as an id is on the page once. */
  linked: boolean
  connected: boolean
  setSwitch: (name: PermissionSwitch, on: boolean) => void
  setHosts: (hosts: SshHost[]) => void
  duplicate: () => void
  rename: (name: string) => void
  remove: () => void
}

/** What a profile allows: its name if it's the user's, every switch that matters and its SSH hosts. */
function ProfileDetail({ entry, custom, linked, connected, setSwitch, setHosts, duplicate, rename, remove }: DetailProps) {
  const own = !entry.builtIn && entry.id !== CURRENT
  const row = (name: PermissionSwitch) => {
    const { label, about, amberWhileOn } = PERMISSIONS[name]
    const on = entry.switches[name]
    return (
      <div key={name} className={FOR_COMMANDS.includes(name) ? 'border-t pl-16' : 'border-t'}>
        <SettingRow
          id={linked ? settingAnchor('permission', name) : undefined}
          name={
            <Hint text={about}>
              <span className={`w-fit ${amberWhileOn && on ? 'text-amber' : ''}`} tabIndex={0}>
                {label}
              </span>
            </Hint>
          }
          description={name === 'allowAll' && on && <span className="text-amber">{ALLOW_ALL_ON}</span>}
        >
          <Switch label={label} checked={on} disabled={!connected} onChange={(next) => setSwitch(name, next)} />
        </SettingRow>
      </div>
    )
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-8 py-4 text-sm text-muted">
        <span className="min-w-[min(180px,100%)] flex-1">{entry.builtIn ? BUILT_IN_HINT : own ? OWN_HINT : null}</span>
        <Button variant="ghost" size="small" disabled={!connected} onClick={duplicate} aria-label={entry.id === CURRENT ? 'Save as profile' : `Duplicate ${entry.name}`}>
          {entry.id === CURRENT ? 'Save as profile' : 'Duplicate'}
        </Button>
        {own && (
          <Button variant="ghost" size="small" disabled={!connected} onClick={remove} aria-label={`Delete ${entry.name}`}>
            Delete
          </Button>
        )}
      </div>
      {own && <NameRow entry={entry} custom={custom} connected={connected} rename={rename} />}
      {shownSwitches(entry.switches).map(row)}
      {entry.switches.allowAll ? (
        <p className="border-t py-12 text-sm text-muted">{FOLDED_SWITCHES}</p>
      ) : (
        <div id={linked ? ANCHORS.sshHosts : undefined} className="scroll-mt-12 rounded-sm border-t py-12 transition-[background-color,box-shadow]">
          <SshHostsEditor hosts={entry.sshHosts ?? []} explained disabled={!connected} onChange={setHosts} />
        </div>
      )}
    </>
  )
}

/** A profile of the user's own: its name, saved when the box loses focus or on Enter, unless it's empty or taken. */
function NameRow({ entry, custom, connected, rename }: { entry: Entry; custom: readonly PermissionProfile[]; connected: boolean; rename: (name: string) => void }) {
  const [name, setName] = useState(entry.name)
  const trimmed = name.trim()
  const clash = [...BUILT_IN_PROFILES, ...custom.filter((p) => p.id !== entry.id)].some((p) => p.name.toLowerCase() === trimmed.toLowerCase())
  const problem = !trimmed ? 'Give it a name.' : clash ? `There's already a profile named ${trimmed}.` : undefined
  const commit = () => {
    if (!problem && trimmed !== entry.name) rename(trimmed)
  }
  return (
    <SettingRow
      name="Name"
      description={problem && <span className="text-red" role="alert">{problem}</span>}
    >
      <input
        aria-label="Profile name"
        className="w-[min(240px,100%)]"
        value={name}
        maxLength={60}
        disabled={!connected}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </SettingRow>
  )
}

