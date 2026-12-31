// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PERMISSION_SWITCHES, type ClientMessage, type PermissionProfile, type PermissionSwitch, type WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog, setToastSink, type ToastRequest } from '../controls.tsx'
import { BUILT_IN_HINT, freeName, PROFILES_HINT, ProfilesSection } from './profiles.tsx'
import { revealSetting, settingAnchor } from './search.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let toasts: ToastRequest[]
beforeEach(() => {
  localStorage.clear()
  toasts = []
  setToastSink((t) => toasts.push(t))
  Element.prototype.scrollIntoView = () => {}
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setToastSink(undefined)
})

const every = (on: boolean) => Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, on])) as Record<PermissionSwitch, boolean>
const careful: PermissionProfile = { id: 'careful', name: 'Careful', switches: { ...every(false), autoRead: true } }
const base: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }
// Every switch off in Settings: what Always ask sets.
const asking: WorkFolder = { ...base, ...every(false) }

function show(workFolder: WorkFolder, sent: ClientMessage[]) {
  const node: ReactNode = (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig transition={{ duration: 0 }}>
        <Tooltip.Provider>
          <ProfilesSection workFolder={workFolder} connected send={(m) => sent.push(m)} />
          <ConfirmDialog />
        </Tooltip.Provider>
      </MotionConfig>
    </LazyMotion>
  )
  act(() => root.render(node))
}

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label)!
const click = (label: string) => act(() => button(label).click())
const pick = (id: string) => act(() => container.querySelector<HTMLButtonElement>(`[data-profile="${id}"]`)!.click())
const customize = (id: string) => act(() => container.querySelector<HTMLButtonElement>(`[data-customize="${id}"] button`)!.click())
// The switches of the one profile whose Customize is open.
const open = () => container.querySelector<HTMLElement>('[data-profile-switches]:not([hidden])')
const picked = () => container.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('data-profile')
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const inDialog = (name: string) => [...confirmDialog()!.querySelectorAll('button')].find((b) => b.textContent === name)!
const settle = () => act(async () => {})
const frames = () => act(async () => await new Promise((done) => setTimeout(done, 60))) // real-time: revealSetting waits on frames
const undo = () => act(() => toasts.at(-1)!.action!.run())
const typeName = (text: string) =>
  act(() => {
    const input = open()!.querySelector<HTMLInputElement>('input[aria-label="Profile name"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const blurName = () => act(() => open()!.querySelector<HTMLInputElement>('input[aria-label="Profile name"]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
const toggle = (label: string) => act(() => open()!.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!.click())
const switchOn = (label: string) => open()!.querySelector(`[role="switch"][aria-label="${label}"]`)?.getAttribute('aria-checked') === 'true'
const profilesSent = (sent: ClientMessage[]) => sent.filter((m): m is Extract<ClientMessage, { type: 'profiles.set' }> => m.type === 'profiles.set')

test('lists the profiles with the one new spaces start on picked; Customize shows what one allows, one at a time', () => {
  const sent: ClientMessage[] = []
  show(asking, sent)
  expect(container.textContent).toContain('New spaces start on')
  expect(container.textContent).toContain(PROFILES_HINT)
  const order = [...container.querySelectorAll<HTMLElement>('[data-profile]')].map((e) => e.dataset.profile)
  expect(order).toEqual(['always-ask', 'read-only', 'allow-within-space', 'allow-all'])
  // No default picked: Settings' switches are all off, which is Always ask.
  expect(picked()).toBe('always-ask')
  expect(open()).toBeNull()
  customize('read-only')
  expect(open()!.dataset.profileSwitches).toBe('read-only')
  expect(switchOn('Read anywhere without asking')).toBe(true)
  expect(switchOn('Run commands without asking')).toBe(false)
  expect(open()!.textContent).toContain(BUILT_IN_HINT)
  expect(button('Delete Read only')).toBeUndefined()
  expect(container.querySelector('input[aria-label="Profile name"]')).toBeNull()
  customize('always-ask')
  expect(open()!.dataset.profileSwitches).toBe('always-ask')
  customize('always-ask')
  expect(open()).toBeNull()
  // Looking at a profile never picks it.
  expect(sent).toEqual([])
  expect(picked()).toBe('always-ask')
})

test('picking a profile sets what new spaces start on at once, and Undo puts back the one before', () => {
  const sent: ClientMessage[] = []
  show({ ...asking, defaultProfile: 'always-ask', profiles: [careful] }, sent)
  pick('always-ask')
  expect(sent).toEqual([])
  pick('careful')
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'careful' }])
  expect(toasts.at(-1)).toMatchObject({ message: 'New spaces start on Careful', action: { label: 'Undo' } })
  sent.length = 0
  undo()
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'always-ask' }])
})

test('Undo brings back switches that matched no profile, and their SSH hosts: there’s no profile to go back to', () => {
  const sent: ClientMessage[] = []
  const mine: WorkFolder = { ...asking, autoRunCommands: true, sshHosts: [{ host: 'old.example.com' }] }
  show(mine, sent)
  expect(picked()).toBe('current')
  pick('read-only')
  sent.length = 0
  undo()
  expect(sent).toEqual([
    { type: 'profiles.setDefault' },
    { type: 'permission.setDefault', name: 'autoRunCommands', enabled: true },
    { type: 'permission.setDefault', name: 'autoFetch', enabled: false },
    { type: 'permission.setDefault', name: 'autoRead', enabled: false },
    { type: 'permission.setSshHosts', hosts: [{ host: 'old.example.com' }] },
  ])
})

test('a link to a profile opens its switches and never picks it; one to a switch opens the picked profile’s', async () => {
  const sent: ClientMessage[] = []
  show({ ...asking, autoRunCommands: true, defaultProfile: 'fast', profiles: [{ ...careful, id: 'fast', name: 'Fast', switches: { ...every(false), autoRunCommands: true } }] }, sent)
  revealSetting(settingAnchor('profile', 'allow-all'))
  await frames()
  expect(open()!.dataset.profileSwitches).toBe('allow-all')
  revealSetting(settingAnchor('permission', 'autoEnvCommands'))
  await frames()
  expect(open()!.dataset.profileSwitches).toBe('fast')
  expect(open()!.contains(document.getElementById(settingAnchor('permission', 'autoEnvCommands')))).toBe(true)
  expect(sent).toEqual([])
  expect(picked()).toBe('fast')
})

test('the switches that only matter while commands run show only then, and keep their values', () => {
  const sent: ClientMessage[] = []
  const envOn = { ...careful, switches: { ...every(false), autoEnvCommands: true } }
  show({ ...asking, profiles: [envOn] }, sent)
  customize('careful')
  const labels = () => [...open()!.querySelectorAll('[role="switch"]')].map((e) => e.getAttribute('aria-label'))
  expect(labels()).not.toContain('Let commands use .env files without asking')
  toggle('Run commands without asking')
  const next = profilesSent(sent)[0]!.profiles[0]!
  expect(next.switches).toEqual({ ...every(false), autoEnvCommands: true, autoRunCommands: true })
  show({ ...asking, profiles: [next] }, sent)
  expect(labels()).toEqual(expect.arrayContaining(['Run network commands without asking', 'Let commands use .env files without asking']))
  expect(switchOn('Let commands use .env files without asking')).toBe(true)
})

test('Allow all reads as the risky one by an amber shield, its name in the text’s own colour so it reads on a picked row', () => {
  show(asking, [])
  expect([...container.querySelectorAll<HTMLElement>('[data-profile]')].filter((row) => row.querySelector('[data-loose-profile].text-amber svg')).map((row) => row.dataset.profile)).toEqual(['allow-all'])
  const name = [...container.querySelectorAll('[data-profile="allow-all"] span')].find((e) => e.firstChild?.nodeValue === 'Allow all')!
  expect(name.closest('.text-amber')).toBeNull()
})

test('changing a switch on a built-in saves a Custom copy and opens it; the built-in is never changed', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  customize('read-only')
  toggle('Run commands without asking')
  const [saved] = profilesSent(sent)
  expect(saved!.profiles).toEqual([
    { id: expect.stringMatching(/^p-/), name: 'Custom', switches: { ...every(false), autoRead: true, autoFetch: true, autoRunCommands: true } },
  ])
  // Read only wasn't the default, so the default stays where it was.
  expect(sent.some((m) => m.type === 'profiles.setDefault')).toBe(false)
  expect(sent.some((m) => m.type === 'permission.setDefault')).toBe(false)
  // Once the core sends it back, the copy is the one picked, and Read only still reads as before.
  const copy = saved!.profiles[0]!
  show({ ...base, profiles: [copy] }, sent)
  expect(open()!.dataset.profileSwitches).toBe(copy.id)
  expect(switchOn('Run commands without asking')).toBe(true)
  customize('read-only')
  expect(switchOn('Run commands without asking')).toBe(false)
  expect(BUILT_IN_HINT).toContain('Custom')
})

test('Allow within space shows what it allows, and changing a switch on it saves a Custom copy instead', () => {
  const sent: ClientMessage[] = []
  show(asking, sent)
  customize('allow-within-space')
  expect(switchOn('Read in the space without asking')).toBe(true)
  for (const on of ['Run commands without asking', 'Fetch web pages without asking', 'Use MCP tools without asking']) expect(switchOn(on), on).toBe(true)
  for (const off of ['Read anywhere without asking', 'Run network commands without asking', 'Allow all'])
    expect(switchOn(off), off).toBe(false)
  expect(button('Delete Allow within space')).toBeUndefined()
  toggle('Use MCP tools without asking')
  expect(profilesSent(sent)[0]!.profiles).toEqual([
    { id: expect.stringMatching(/^p-/), name: 'Custom', switches: { ...every(false), autoReadInSpace: true, autoRunCommands: true, autoFetch: true } },
  ])
  expect(sent.some((m) => m.type === 'permission.setDefault')).toBe(false)
})

test('a profile saved before Read in the space without asking existed shows it off, and saves it', () => {
  const sent: ClientMessage[] = []
  const { autoReadInSpace: _, ...old } = careful.switches
  show({ ...base, profiles: [{ ...careful, switches: old as typeof careful.switches }] }, sent)
  customize('careful')
  expect(switchOn('Read in the space without asking')).toBe(false)
  toggle('Run commands without asking')
  expect(profilesSent(sent)[0]!.profiles).toEqual([{ ...careful, switches: { ...careful.switches, autoRunCommands: true } }])
})

test('changing the default built-in makes the Custom copy the default too, under a free name', () => {
  const sent: ClientMessage[] = []
  show({ ...asking, profiles: [{ ...careful, name: 'Custom' }] }, sent)
  expect(picked()).toBe('always-ask')
  customize('always-ask')
  toggle('Read anywhere without asking')
  const copy = profilesSent(sent)[0]!.profiles.at(-1)!
  expect(copy.name).toBe('Custom 2')
  expect(sent.at(-1)).toEqual({ type: 'profiles.setDefault', profile: copy.id })
})

test('Settings’ switches that match no profile show as Custom, picked, and change in place', () => {
  const sent: ClientMessage[] = []
  // From before profiles: commands run without asking, but nothing else, and an SSH host.
  show({ ...asking, autoRunCommands: true, sshHosts: [{ host: 'old.example.com' }] }, sent)
  expect(picked()).toBe('current')
  const row = container.querySelector('[data-profile="current"]')!
  expect(row.textContent).toContain('Custom')
  customize('current')
  expect(switchOn('Run commands without asking')).toBe(true)
  expect(container.textContent).toContain('old.example.com')
  toggle('Read anywhere without asking')
  expect(sent).toEqual([{ type: 'permission.setDefault', name: 'autoRead', enabled: true }])
  sent.length = 0
  click('Save as profile')
  expect(profilesSent(sent)[0]!.profiles).toEqual([
    { id: expect.stringMatching(/^p-/), name: 'Custom', switches: { ...every(false), autoRunCommands: true }, sshHosts: [{ host: 'old.example.com' }] },
  ])
})

test('a profile of your own changes in place, renames on blur, and refuses a name already taken', () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  customize('careful')
  toggle('Read anywhere without asking')
  expect(sent).toEqual([{ type: 'profiles.set', profiles: [{ ...careful, switches: every(false) }] }])
  sent.length = 0
  typeName('read only')
  expect(container.textContent).toContain("There's already a profile named read only.")
  blurName()
  expect(sent).toEqual([])
  typeName('Very careful')
  blurName()
  expect(sent).toEqual([{ type: 'profiles.set', profiles: [{ ...careful, name: 'Very careful' }] }])
})

test('Allow all asks first, on a profile and as the default', async () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  customize('careful')
  toggle('Allow all')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Allow everything for every space on Careful?')
  act(() => inDialog('Cancel').click())
  await settle()
  expect(sent).toEqual([])
  pick('allow-all')
  await settle()
  expect(sent).toEqual([])
  expect(confirmDialog()!.textContent).toContain('use your logins and keys without asking')
  expect(confirmDialog()!.textContent).toContain('Allow everything in new spaces, and any you haven’t set yourself?')
  act(() => inDialog('Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'allow-all' }])
})

test('Duplicate, and New profile under More', () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  expect(button('New profile').closest('details[data-advanced="permissions"]')).not.toBeNull()
  customize('careful')
  click('Duplicate Careful')
  expect(profilesSent(sent)[0]!.profiles.at(-1)).toMatchObject({ name: 'Careful copy', switches: careful.switches })
  sent.length = 0
  click('New profile')
  expect(profilesSent(sent)[0]!.profiles.at(-1)).toMatchObject({ name: 'New profile', switches: every(false) })
  expect(freeName('Careful', [careful])).toBe('Careful 2')
})

test('Delete asks, then saves the list without it', async () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  customize('careful')
  click('Delete Careful')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Spaces on it move to Always ask')
  act(() => inDialog('Delete').click())
  await settle()
  expect(sent).toEqual([{ type: 'profiles.set', profiles: [] }])
})

test('a profile keeps its own allowed SSH hosts, added and removed in place', () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [{ ...careful, sshHosts: [{ host: 'old.example.com' }] }] }, sent)
  customize('careful')
  const typeInto = (label: string, value: string) =>
    act(() => {
      const input = container.querySelector<HTMLInputElement>(`[data-profile-switches]:not([hidden]) input[aria-label="${label}"]`)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  typeInto('SSH host', ' deploy@build.example.com ')
  typeInto('SSH key (optional)', '~/.ssh/deploy')
  act(() => [...open()!.querySelectorAll('button')].find((b) => b.textContent === 'Add')!.click())
  expect(profilesSent(sent).at(-1)!.profiles[0]!.sshHosts).toEqual([{ host: 'old.example.com' }, { host: 'deploy@build.example.com', key: '~/.ssh/deploy' }])
})

test('the switches a new install starts with match no built-in profile, so they show as Custom', () => {
  show(base, [])
  expect(picked()).toBe('current')
  customize('current')
  expect(switchOn('Run commands without asking')).toBe(true)
})

test('Allow all hides the switches it overrides and says they’re kept', () => {
  show({ ...base, allowAll: true }, [])
  expect(picked()).toBe('allow-all')
  customize('allow-all')
  expect(open()!.querySelectorAll('[role="switch"]')).toHaveLength(1)
  expect(container.textContent).toContain('are kept for when you turn Allow all off')
})
