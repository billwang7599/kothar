// Settings → Permissions → Profiles: the three built-in permission profiles (read only here: what each one sets), the
// user's own (create, rename, edit, duplicate, delete), and the profile new spaces start on. A profile is a set of every
// permission switch plus allowed SSH hosts; the core keeps the user's in settings.json and puts chats on them (core
// profiles.ts). Editing one updates every chat on it; deleting one moves its chats to Always ask with a notice.
import { useState } from 'react'
import {
  BUILT_IN_PROFILES,
  PERMISSION_DEFAULTS,
  PERMISSION_SWITCHES,
  profileOf,
  type ClientMessage,
  type PermissionProfile,
  type PermissionSwitch,
  type SshHost,
  type WorkFolder,
} from '@kothar/core/shared'
import { PERMISSIONS, setAllowAll } from '../context-panel.tsx'
import { Button, CHAT_NOUN, confirm, Select, Switch } from '../controls.tsx'
import { SSH_HOSTS_ABOUT, SshHostsEditor } from '../ssh-hosts.tsx'
import { switchesSummary } from '../chat/permission-chip.tsx'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS, settingAnchor } from './search.ts'

const PILL = 'rounded-full border px-6 text-xs text-muted'
const NO_DEFAULT = '__none'

export const PROFILES_HINT =
  `Pick one for a ${CHAT_NOUN.one} from the shield in its message box. Picking one sets that ${CHAT_NOUN.one}’s switches; ` +
  `editing a profile updates every ${CHAT_NOUN.one} on it.`

type Props = { workFolder: WorkFolder; connected: boolean; send: (m: ClientMessage) => void }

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

export function ProfilesSection({ workFolder, connected, send }: Props) {
  const custom = workFolder.profiles ?? []
  const [editing, setEditing] = useState<PermissionProfile | null>(null)
  const save = (profiles: PermissionProfile[]) => send({ type: 'profiles.set', profiles })
  const duplicate = (from: { name: string; switches: Partial<Record<PermissionSwitch, boolean>>; sshHosts?: SshHost[] }) =>
    setEditing({
      id: newId(custom),
      name: freeName(`${from.name} copy`, custom),
      switches: fullSwitches(from.switches),
      ...(from.sshHosts?.length && { sshHosts: from.sshHosts }),
    })
  const remove = async (profile: PermissionProfile) => {
    const body = "Chats on it move to Always ask, and say so above their message box."
    if (!(await confirm({ text: `Delete ${profile.name}?`, body, ok: 'Delete', danger: true }))) return
    save(custom.filter((p) => p.id !== profile.id))
  }
  const setDefault = (id: string) => {
    const apply = () => send({ type: 'profiles.setDefault', ...(id !== NO_DEFAULT && { profile: id }) })
    if (id === 'allow-all') return void setAllowAll(true, `for every new ${CHAT_NOUN.one}`, apply)
    apply()
  }
  const isNew = editing !== null && !custom.some((p) => p.id === editing.id)
  return (
    <Section
      id={ANCHORS.profiles}
      title="Profiles"
      hint={PROFILES_HINT}
      action={
        <Button
          variant="ghost"
          size="small"
          disabled={!connected || editing !== null}
          onClick={() => duplicate({ name: 'New profile', switches: BUILT_IN_PROFILES[0]!.switches })}
        >
          New profile
        </Button>
      }
    >
      <SettingRow id={ANCHORS.defaultProfile} name={`Profile for new ${CHAT_NOUN.many}`} hint={`A new ${CHAT_NOUN.one} starts on it. Without one, it follows the switches below.`}>
        <Select
          label={`Profile for new ${CHAT_NOUN.many}`}
          value={workFolder.defaultProfile && profileOf(workFolder.defaultProfile, custom) ? workFolder.defaultProfile : NO_DEFAULT}
          disabled={!connected}
          options={[
            { value: NO_DEFAULT, label: 'None: the switches below' },
            ...BUILT_IN_PROFILES.map((p) => ({ value: p.id, label: p.name })),
            ...custom.map((p) => ({ value: p.id, label: p.name })),
          ]}
          onChange={setDefault}
        />
      </SettingRow>
      {BUILT_IN_PROFILES.map((p) => (
        <SettingRow
          key={p.id}
          id={settingAnchor('profile', p.id)}
          name={
            <span className="flex flex-wrap items-center gap-8">
              <span className={p.id === 'allow-all' ? 'text-amber' : ''}>{p.name}</span>
              <span className={PILL}>Built in</span>
            </span>
          }
          description={p.about}
        >
          <Button variant="ghost" size="small" disabled={!connected || editing !== null} onClick={() => duplicate(p)} aria-label={`Duplicate ${p.name}`}>
            Duplicate
          </Button>
        </SettingRow>
      ))}
      {custom.map((p) =>
        editing?.id === p.id ? (
          <ProfileEditor key={p.id} draft={editing} setDraft={setEditing} custom={custom} save={save} connected={connected} />
        ) : (
          <SettingRow key={p.id} id={settingAnchor('profile', p.id)} name={p.name} description={switchesSummary(p.switches, p.sshHosts?.length ?? 0)}>
            <Button variant="ghost" size="small" disabled={!connected || editing !== null} onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
              Edit
            </Button>
            <Button variant="ghost" size="small" disabled={!connected || editing !== null} onClick={() => duplicate(p)} aria-label={`Duplicate ${p.name}`}>
              Duplicate
            </Button>
            <Button variant="ghost" size="small" disabled={!connected || editing !== null} onClick={() => void remove(p)} aria-label={`Delete ${p.name}`}>
              Delete
            </Button>
          </SettingRow>
        ),
      )}
      {isNew && <ProfileEditor draft={editing} setDraft={setEditing} custom={custom} save={save} connected={connected} />}
    </Section>
  )
}

type EditorProps = {
  draft: PermissionProfile
  setDraft: (draft: PermissionProfile | null) => void
  custom: readonly PermissionProfile[]
  save: (profiles: PermissionProfile[]) => void
  connected: boolean
}

/** One profile being made or edited: its name, every switch and its SSH hosts, saved together. */
function ProfileEditor({ draft, setDraft, custom, save, connected }: EditorProps) {
  const name = draft.name.trim()
  const clash = [...BUILT_IN_PROFILES, ...custom.filter((p) => p.id !== draft.id)].some((p) => p.name.toLowerCase() === name.toLowerCase())
  const problem = !name ? 'Give it a name.' : clash ? `There's already a profile named ${name}.` : undefined
  const set = (change: Partial<PermissionProfile>) => setDraft({ ...draft, ...change })
  const submit = async () => {
    if (problem) return
    const was = custom.find((p) => p.id === draft.id)
    const saved = { ...draft, name }
    if (saved.switches.allowAll && !was?.switches.allowAll) {
      let ok = false
      await setAllowAll(true, `for every ${CHAT_NOUN.one} on ${name}`, () => (ok = true))
      if (!ok) return
    }
    save(was ? custom.map((p) => (p.id === draft.id ? saved : p)) : [...custom, saved])
    setDraft(null)
  }
  return (
    <div className="flex flex-col gap-10 border-t py-12" data-profile-editor={draft.id}>
      <label className="flex flex-col gap-4 text-sm">
        <span className="text-muted">Name</span>
        <input aria-label="Profile name" className="w-full" value={draft.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} />
      </label>
      {problem && <p className="text-sm text-red" role="alert">{problem}</p>}
      <div className="flex flex-col">
        {PERMISSION_SWITCHES.map((s) => (
          <div key={s} className="flex items-center justify-between gap-12 py-6">
            <span className={`text-sm ${s === 'allowAll' && draft.switches[s] ? 'text-amber' : ''}`}>{PERMISSIONS[s].label}</span>
            <Switch
              label={PERMISSIONS[s].label}
              checked={draft.switches[s]}
              onChange={(on) => set({ switches: { ...draft.switches, [s]: on } })}
            />
          </div>
        ))}
      </div>
      <SshHostsEditor
        hosts={draft.sshHosts ?? []}
        about={SSH_HOSTS_ABOUT}
        disabled={false}
        onChange={(hosts) => set({ sshHosts: hosts.length ? hosts : undefined })}
      />
      <div className="flex justify-end gap-6">
        <Button variant="ghost" size="small" onClick={() => setDraft(null)}>
          Cancel
        </Button>
        <Button size="small" disabled={!connected || !!problem} onClick={() => void submit()}>
          Save
        </Button>
      </div>
    </div>
  )
}
