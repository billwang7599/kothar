import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { checkProfiles } from './profiles.ts'
import { BUILT_IN_PROFILES, PERMISSION_SWITCHES, switchedOn, type ChatInfo, type CoreMessage, type PermissionProfile, type PermissionSwitch } from './shared.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(() => {
  for (const core of cores.splice(0)) core.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const every = (on: boolean) => Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, on])) as Record<PermissionSwitch, boolean>
const careful: PermissionProfile = { id: 'careful', name: 'Careful', switches: { ...every(false), autoRead: true }, sshHosts: [{ host: 'deploy.example.com' }] }
const fast: PermissionProfile = { id: 'fast', name: 'Fast', switches: { ...every(true), allowAll: false, editAnywhere: false } }

function start() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-profiles-'))
  dirs.push(garage)
  const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  const space = (name = 'Payments') => {
    handle({ type: 'chat.create', name })
    const added = messages.filter((m) => m.type === 'chat.added').at(-1) as Extract<CoreMessage, { type: 'chat.added' }>
    return added.chat.id
  }
  const chat = (id: string) => JSON.parse(readFileSync(join(garage, 'chats', id, 'chat.json'), 'utf8')) as ChatInfo
  const settings = () => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  return { core, handle, space, chat, settings, messages }
}

const switchesOf = (info: ChatInfo) => Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, info[s]]))

describe('checkProfiles', () => {
  it('takes a value for every switch, a name and an id that isn’t built in', () => {
    expect(checkProfiles([careful])).toEqual([careful])
    expect(() => checkProfiles([{ ...careful, id: 'read-only' }])).toThrow(/can't be a profile's id/)
    expect(() => checkProfiles([careful, { ...fast, id: 'careful' }])).toThrow(/can't be a profile's id/)
    expect(() => checkProfiles([{ ...careful, name: ' ' }])).toThrow(/needs a name/)
    expect(() => checkProfiles([{ ...careful, name: 'always ask' }])).toThrow(/already a profile named/)
    expect(() => checkProfiles([{ ...careful, switches: { autoRead: true } }])).toThrow(/every switch/)
    expect(() => checkProfiles([{ ...careful, sshHosts: [{ host: 'not a host' }] }])).toThrow(/isn't a host/)
  })
})

describe('permission profiles', () => {
  it('picking what new spaces start on never changes a space with its own pick, whichever way it goes', () => {
    const t = start()
    t.handle({ type: 'profiles.setDefault', profile: 'always-ask' })
    const own = t.space('Own')
    t.handle({ type: 'chat.setProfile', chatId: own, profile: 'read-only' })
    const before = t.chat(own)
    for (const profile of ['allow-all', 'allow-within-space', 'always-ask']) {
      t.handle({ type: 'profiles.setDefault', profile })
      expect(t.chat(own)).toEqual(before)
      // What it's allowed is its own switches: every one is set on it, so none falls through to Settings'.
      const allowed = Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, switchedOn(s, t.chat(own), t.settings())]))
      expect(allowed).toEqual(BUILT_IN_PROFILES.find((p) => p.id === 'read-only')!.switches)
    }
  })

  it('are saved in settings.json as plain JSON and sent with Settings', () => {
    const t = start()
    t.handle({ type: 'profiles.set', profiles: [careful] })
    t.handle({ type: 'profiles.setDefault', profile: 'careful' })
    expect(t.settings()).toMatchObject({ permissionProfiles: [careful], defaultProfile: 'careful' })
    expect(t.core.workFolder()).toMatchObject({ profiles: [careful], defaultProfile: 'careful' })
    expect(() => t.handle({ type: 'profiles.setDefault', profile: 'nope' })).toThrow(/no profile/)
  })

  it('put a chat on a profile: its switches and SSH hosts become the chat’s own, with the profile’s id', () => {
    const t = start()
    t.handle({ type: 'profiles.set', profiles: [careful] })
    const id = t.space()
    t.handle({ type: 'chat.setProfile', chatId: id, profile: 'careful' })
    expect(t.chat(id)).toMatchObject({ ...careful.switches, sshHosts: careful.sshHosts, profile: 'careful' })
    t.handle({ type: 'chat.setProfile', chatId: id, profile: 'read-only' })
    expect(switchesOf(t.chat(id))).toEqual(BUILT_IN_PROFILES[1]!.switches)
    expect(t.chat(id)).not.toHaveProperty('sshHosts')
    expect(t.chat(id).profile).toBe('read-only')
    expect(() => t.handle({ type: 'chat.setProfile', chatId: id, profile: 'gone' })).toThrow(/no profile/)
  })

  it('Allow all sets only its own switch, and keeps the chat’s others for when it’s turned off', () => {
    const t = start()
    const id = t.space()
    t.handle({ type: 'chat.setProfile', chatId: id, profile: 'read-only' })
    t.handle({ type: 'chat.setProfile', chatId: id, profile: 'allow-all' })
    expect(t.chat(id)).toMatchObject({ allowAll: true, autoRead: true, autoRunCommands: false, profile: 'allow-all' })
  })

  it('a switch changed by hand drops the chat’s profile, so it reads Custom', () => {
    const t = start()
    const id = t.space()
    t.handle({ type: 'chat.setProfile', chatId: id, profile: 'always-ask' })
    t.handle({ type: 'chat.setPermission', chatId: id, name: 'autoFetch', enabled: true })
    expect(t.chat(id)).not.toHaveProperty('profile')
    expect(t.chat(id).autoFetch).toBe(true)
  })

  it('editing a profile updates every chat on it; others are left alone', () => {
    const t = start()
    t.handle({ type: 'profiles.set', profiles: [careful, fast] })
    const a = t.space('A')
    const b = t.space('B')
    t.handle({ type: 'chat.setProfile', chatId: a, profile: 'careful' })
    t.handle({ type: 'chat.setProfile', chatId: b, profile: 'fast' })
    const edited = { ...careful, name: 'Very careful', switches: every(false) }
    t.handle({ type: 'profiles.set', profiles: [edited, fast] })
    expect(switchesOf(t.chat(a))).toEqual(every(false))
    expect(t.chat(a).profile).toBe('careful')
    expect(switchesOf(t.chat(b))).toEqual(fast.switches)
  })

  it('deleting a profile puts its chats on Always ask with a notice, and drops it as the default', () => {
    const t = start()
    t.handle({ type: 'profiles.set', profiles: [careful] })
    t.handle({ type: 'profiles.setDefault', profile: 'careful' })
    const id = t.space()
    t.handle({ type: 'chat.setProfile', chatId: id, profile: 'careful' })
    t.handle({ type: 'profiles.set', profiles: [] })
    expect(t.chat(id)).toMatchObject({ ...every(false), profile: 'always-ask', profileNotice: 'Careful was deleted, so this chat is on Always ask now.' })
    expect(t.chat(id)).not.toHaveProperty('sshHosts')
    expect(t.settings()).not.toHaveProperty('permissionProfiles')
    expect(t.settings()).not.toHaveProperty('defaultProfile')
    t.handle({ type: 'chat.dismissProfileNotice', chatId: id })
    expect(t.chat(id)).not.toHaveProperty('profileNotice')
    expect(t.chat(id).profile).toBe('always-ask')
  })

  it('a new space starts on the default profile; without one, nothing is set', () => {
    const t = start()
    const before = t.space('Before')
    expect(t.chat(before)).not.toHaveProperty('profile')
    expect(t.chat(before)).not.toHaveProperty('autoRead')
    t.handle({ type: 'profiles.setDefault', profile: 'read-only' })
    const after = t.space('After')
    expect(t.chat(after)).toMatchObject({ ...BUILT_IN_PROFILES[1]!.switches, profile: 'read-only' })
    // The older space keeps what it had: nothing is rewritten until the user picks.
    expect(t.chat(before)).not.toHaveProperty('profile')
  })

  it('the default profile is also the switches every chat follows: picked, edited, and Allow all keeping SSH hosts', () => {
    const t = start()
    t.handle({ type: 'permission.setSshHosts', hosts: [{ host: 'old.example.com' }] })
    t.handle({ type: 'profiles.set', profiles: [careful] })
    t.handle({ type: 'profiles.setDefault', profile: 'careful' })
    expect(t.settings()).toMatchObject({ ...careful.switches, sshHosts: careful.sshHosts })
    // Editing the default profile rewrites the defaults too.
    t.handle({ type: 'profiles.set', profiles: [{ ...careful, switches: { ...careful.switches, autoFetch: true }, sshHosts: undefined }] })
    expect(t.settings()).toMatchObject({ autoFetch: true, autoRead: true })
    expect(t.settings()).not.toHaveProperty('sshHosts')
    t.handle({ type: 'permission.setSshHosts', hosts: [{ host: 'kept.example.com' }] })
    t.handle({ type: 'profiles.setDefault', profile: 'allow-all' })
    expect(t.settings()).toMatchObject({ allowAll: true, autoRead: true, sshHosts: [{ host: 'kept.example.com' }] })
    // Clearing the default leaves the switches as they are.
    t.handle({ type: 'profiles.setDefault' })
    expect(t.settings()).toMatchObject({ allowAll: true })
    expect(t.settings()).not.toHaveProperty('defaultProfile')
  })
})
