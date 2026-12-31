// Settings → Permissions, profile first: pick a profile, then see and change what it allows. A profile is a set of
// every permission switch plus allowed SSH hosts; the core keeps the user's in settings.json and puts chats on them
// (core profiles.ts). The four built-in ones never change: changing a switch on one saves a copy named Custom and
// picks it instead. The default profile is what new spaces start on and what every chat without switches of its own
// follows (the core writes its values onto Settings' switches). Settings whose switches match no profile, from before
// profiles or edited elsewhere, show as Custom (your current switches) and are edited in place, so nothing is lost.
import { useEffect, useRef, useState } from 'react'
import {
  BUILT_IN_PROFILES,
  PERMISSION_DEFAULTS,
  PERMISSION_SWITCHES,
  sshHostsOf,
  switchedOn,
  type ClientMessage,
  type PermissionProfile,
  type PermissionSwitch,
  type SshHost,
  type WorkFolder,
} from '@kothar/core/shared'
import { ALLOW_ALL_ON, FOLDED_SWITCHES, PERMISSIONS, setAllowAll } from '../context-panel.tsx'
import { Button, CHAT_NOUN, confirm, Hint, Switch } from '../controls.tsx'
import { SshHostsEditor } from '../ssh-hosts.tsx'
import { switchesSummary } from '@kothar/core/permission-words'
import { ShieldIcon } from '../chat/permission-chip.tsx'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS, REVEAL_EVENT, settingAnchor } from './search.ts'

const PILL = 'rounded-full border px-6 text-xs text-muted'

/** The pseudo profile for Settings' own switches when they match no profile. */
export const CURRENT = 'current'
const CURRENT_ABOUT = 'Your current switches, which match no profile. Changes apply as you make them.'

export const PROFILES_HINT = 'Pick a profile to see what it allows.'
const PROFILES_MORE =
  `A ${CHAT_NOUN.one} picks its own from the shield in its message box; editing a profile updates every ${CHAT_NOUN.one} on it.`
export const BUILT_IN_HINT = 'A preset, so it never changes: changing a switch saves a copy named Custom and picks that.'
const DEFAULT_HINT = `New ${CHAT_NOUN.many} start on it, and every ${CHAT_NOUN.one} and subagent without switches of its own follows it.`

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

export function ProfilesSection({ workFolder, connected, send }: Props) {
  const custom = workFolder.profiles ?? []
  const { entries, defaultId } = profileEntries(workFolder)
  const [selectedId, setSelectedId] = useState(defaultId)
  // When the default changes (picked here, or Settings' switches now match another profile), it's the one shown.
  const [shownDefault, setShownDefault] = useState(defaultId)
  if (shownDefault !== defaultId) {
    setShownDefault(defaultId)
    setSelectedId(defaultId)
  }
  // A profile just made here isn't in the list until the core sends it back: keep it picked meanwhile.
  const selected = entries.find((e) => e.id === selectedId) ?? entries.find((e) => e.id === defaultId)!
  const save = (profiles: PermissionProfile[]) => send({ type: 'profiles.set', profiles })
  const makeDefault = (id: string) => send({ type: 'profiles.setDefault', profile: id })

  /** Saves a new profile made from another, picks it, and makes it the default when the one it came from was. */
  const saveCopy = (from: Entry, name: string, change: Partial<Pick<Entry, 'switches' | 'sshHosts'>> = {}) => {
    const sshHosts = 'sshHosts' in change ? change.sshHosts : from.sshHosts
    const copy: PermissionProfile = { id: newId(custom), name: freeName(name, custom), switches: change.switches ?? from.switches, ...(sshHosts?.length && { sshHosts }) }
    save([...custom, copy])
    if (from.id === defaultId) makeDefault(copy.id)
    setSelectedId(copy.id)
  }

  /** Changes the picked profile: a built-in one becomes a Custom copy, Settings' own switches change in place. */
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

  const setDefault = (entry: Entry) => {
    if (entry.switches.allowAll) return void setAllowAll(true, `for every new ${CHAT_NOUN.one}`, () => makeDefault(entry.id))
    makeDefault(entry.id)
  }

  const rename = (entry: Entry, name: string) => save(custom.map((p) => (p.id === entry.id ? { ...p, name } : p)))

  const remove = async (entry: Entry) => {
    const body = `${CHAT_NOUN.many[0]!.toUpperCase()}${CHAT_NOUN.many.slice(1)} on it move to Always ask, and say so above their message box.`
    if (!(await confirm({ text: `Delete ${entry.name}?`, body, ok: 'Delete', danger: true }))) return
    save(custom.filter((p) => p.id !== entry.id))
    setSelectedId(defaultId === entry.id ? 'always-ask' : defaultId)
  }

  return (
    <>
      <Section
        id={ANCHORS.profiles}
        title="Profiles"
        hint={PROFILES_HINT}
        more={PROFILES_MORE}
        action={
          <Button variant="ghost" size="small" className="-mx-8" disabled={!connected} onClick={() => saveCopy({ ...entries[0]!, id: '' }, 'New profile')}>
            New profile
          </Button>
        }
      >
        <div role="radiogroup" aria-label="Profiles" className="flex flex-col py-4">
          {entries.map((entry) => (
            <ProfileRow key={entry.id} entry={entry} picked={entry.id === selected.id} isDefault={entry.id === defaultId} pick={() => setSelectedId(entry.id)} />
          ))}
        </div>
      </Section>
      <ProfileDetail
        key={selected.id}
        entry={selected}
        custom={custom}
        isDefault={selected.id === defaultId}
        connected={connected}
        setSwitch={(name, on) => setSwitch(selected, name, on)}
        setHosts={(hosts) => change(selected, { sshHosts: hosts.length ? hosts : undefined })}
        setDefault={() => setDefault(selected)}
        duplicate={() => saveCopy(selected, selected.id === CURRENT ? 'Custom' : `${selected.name} copy`)}
        rename={(name) => rename(selected, name)}
        remove={() => void remove(selected)}
      />
    </>
  )
}

type RowProps = { entry: Entry; picked: boolean; isDefault: boolean; pick: () => void }

/** One profile in the list: its name, whether it's the default, and what it allows in a line. Search and links reveal it picked. */
function ProfileRow({ entry, picked, isDefault, pick }: RowProps) {
  const ref = useRef<HTMLButtonElement>(null)
  const latest = useRef(pick)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  latest.current = pick
  useEffect(() => {
    const el = ref.current
    const reveal = () => latest.current()
    el?.addEventListener(REVEAL_EVENT, reveal)
    return () => el?.removeEventListener(REVEAL_EVENT, reveal)
  }, [])
  return (
    <button
      ref={ref}
      type="button"
      role="radio"
      aria-checked={picked}
      id={settingAnchor('profile', entry.id)}
      data-profile={entry.id}
      onClick={pick}
      className={`flex scroll-mt-12 items-start gap-8 rounded-sm px-8 py-8 text-left transition-[background-color,box-shadow] not-first:mt-2 hover:bg-hover ${picked ? 'bg-raised shadow-raised' : ''}`}
    >
      <span className={`mt-4 flex size-12 shrink-0 items-center justify-center rounded-full border ${picked ? 'border-accent' : 'border-muted'}`} aria-hidden="true">
        {picked && <span className="size-6 rounded-full bg-accent" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="flex flex-wrap items-center gap-8">
          <span className="flex items-center gap-6">
            {entry.name}
            {/* The amber shield the message box shows for it, not an amber name: on a picked or hovered row that was too faint. */}
            {entry.switches.allowAll && (
              <span className="shrink-0 text-amber" data-loose-profile>
                <ShieldIcon />
              </span>
            )}
          </span>
          {isDefault && <span className={`${PILL} border-accent text-accent`}>Default</span>}
        </span>
        <span className="text-sm text-muted">{entry.about}</span>
      </span>
    </button>
  )
}

type DetailProps = {
  entry: Entry
  custom: readonly PermissionProfile[]
  isDefault: boolean
  connected: boolean
  setSwitch: (name: PermissionSwitch, on: boolean) => void
  setHosts: (hosts: SshHost[]) => void
  setDefault: () => void
  duplicate: () => void
  rename: (name: string) => void
  remove: () => void
}

// Allow all last, under the switches it overrides.
const SWITCH_ORDER = [...PERMISSION_SWITCHES.filter((s) => s !== 'allowAll'), 'allowAll' as const]

/** What the picked profile allows: its name, whether it's the default, every switch and its SSH hosts. */
function ProfileDetail({ entry, custom, isDefault, connected, setSwitch, setHosts, setDefault, duplicate, rename, remove }: DetailProps) {
  const allowAll = entry.switches.allowAll
  const editableName = !entry.builtIn && entry.id !== CURRENT
  const title = (
    <span className="flex flex-wrap items-center gap-8">
      {entry.name}
      {entry.builtIn && (
        <Hint text={BUILT_IN_HINT}>
          <span className={`${PILL} font-sans tracking-normal normal-case`} tabIndex={0}>
            Preset
          </span>
        </Hint>
      )}
    </span>
  )
  const row = (name: PermissionSwitch) => {
    const { label, about, amberWhileOn } = PERMISSIONS[name]
    const on = entry.switches[name]
    return (
      <SettingRow
        key={name}
        id={settingAnchor('permission', name)}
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
    )
  }
  return (
    <Section
      id={settingAnchor('profile-detail')}
      title={title}
      action={
        <span className="-mx-8 flex flex-wrap gap-6">
          <Button variant="ghost" size="small" disabled={!connected} onClick={duplicate} aria-label={entry.id === CURRENT ? 'Save as profile' : `Duplicate ${entry.name}`}>
            {entry.id === CURRENT ? 'Save as profile' : 'Duplicate'}
          </Button>
          {editableName && (
            <Button variant="ghost" size="small" disabled={!connected} onClick={remove} aria-label={`Delete ${entry.name}`}>
              Delete
            </Button>
          )}
        </span>
      }
    >
      {editableName && <NameRow entry={entry} custom={custom} connected={connected} rename={rename} />}
      <SettingRow
        id={ANCHORS.defaultProfile}
        name="Default"
        description={isDefault ? <Hint text={DEFAULT_HINT}><span tabIndex={0}>New {CHAT_NOUN.many} and subagents use this</span></Hint> : undefined}
      >
        {!isDefault && (
          <Hint text={DEFAULT_HINT}>
            <Button size="small" disabled={!connected} onClick={setDefault}>
              Make default
            </Button>
          </Hint>
        )}
      </SettingRow>
      {(allowAll ? (['allowAll'] as const) : SWITCH_ORDER).map(row)}
      {allowAll ? (
        <p className="border-t py-12 text-sm text-muted">{FOLDED_SWITCHES}</p>
      ) : (
        <div id={ANCHORS.sshHosts} className="scroll-mt-12 rounded-sm border-t py-12 transition-[background-color,box-shadow]">
          <SshHostsEditor hosts={entry.sshHosts ?? []} explained disabled={!connected} onChange={setHosts} />
        </div>
      )}
    </Section>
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

