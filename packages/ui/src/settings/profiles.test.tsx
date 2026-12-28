// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PERMISSION_SWITCHES, type ClientMessage, type PermissionProfile, type PermissionSwitch, type WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import { BUILT_IN_HINT, freeName, ProfilesSection } from './profiles.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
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
const picked = () => container.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('data-profile')
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const inDialog = (name: string) => [...confirmDialog()!.querySelectorAll('button')].find((b) => b.textContent === name)!
const settle = () => act(async () => {})
const typeName = (text: string) =>
  act(() => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Profile name"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const blurName = () => act(() => container.querySelector<HTMLInputElement>('input[aria-label="Profile name"]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
const toggle = (label: string) => act(() => container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!.click())
const switchOn = (label: string) => container.querySelector(`[role="switch"][aria-label="${label}"]`)?.getAttribute('aria-checked') === 'true'
const profilesSent = (sent: ClientMessage[]) => sent.filter((m): m is Extract<ClientMessage, { type: 'profiles.set' }> => m.type === 'profiles.set')

test('lists the profiles; the default is picked at first and shows what it allows, one switch each', () => {
  show(asking, [])
  const text = container.textContent!
  for (const name of ['Always ask', 'Read only', 'Allow within space', 'Allow all']) expect(text).toContain(name)
  // Once, beside the picked one's name, not on every row.
  expect(text.match(/Preset/g)).toHaveLength(1)
  expect(text).not.toContain('Built in')
  const order = [...container.querySelectorAll<HTMLElement>('[data-profile]')].map((e) => e.dataset.profile)
  expect(order).toEqual(['always-ask', 'read-only', 'allow-within-space', 'allow-all'])
  // No default picked: Settings' switches are all off, which is Always ask.
  expect(picked()).toBe('always-ask')
  expect(container.querySelector('[data-profile="always-ask"]')!.textContent).toContain('Default')
  expect(container.querySelectorAll('[role="switch"]')).toHaveLength(PERMISSION_SWITCHES.length)
  pick('read-only')
  expect(switchOn('Read anywhere without asking')).toBe(true)
  expect(switchOn('Run commands without asking')).toBe(false)
  expect(button('Delete Read only')).toBeUndefined()
  expect(container.querySelector('input[aria-label="Profile name"]')).toBeNull()
})

test('Allow all reads as the risky one by an amber shield, its name in the text’s own colour so it reads on a picked row', () => {
  show(asking, [])
  expect([...container.querySelectorAll<HTMLElement>('[data-profile]')].filter((row) => row.querySelector('[data-loose-profile].text-amber svg')).map((row) => row.dataset.profile)).toEqual(['allow-all'])
  const name = [...container.querySelectorAll('[data-profile="allow-all"] span')].find((e) => e.firstChild?.nodeValue === 'Allow all')!
  expect(name.closest('.text-amber')).toBeNull()
})

test('changing a switch on a built-in saves a Custom copy and picks it; the built-in is never changed', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  pick('read-only')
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
  expect(picked()).toBe(copy.id)
  expect(switchOn('Run commands without asking')).toBe(true)
  pick('read-only')
  expect(switchOn('Run commands without asking')).toBe(false)
  expect(container.querySelector('[data-hint]')).toBeTruthy()
  expect(BUILT_IN_HINT).toContain('Custom')
})

test('Allow within space shows what it allows, and changing a switch on it saves a Custom copy instead', () => {
  const sent: ClientMessage[] = []
  show(asking, sent)
  pick('allow-within-space')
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
  pick('careful')
  expect(switchOn('Read in the space without asking')).toBe(false)
  toggle('Run commands without asking')
  expect(profilesSent(sent)[0]!.profiles).toEqual([{ ...careful, switches: { ...careful.switches, autoRunCommands: true } }])
})

test('changing the default built-in makes the Custom copy the default too, under a free name', () => {
  const sent: ClientMessage[] = []
  show({ ...asking, profiles: [{ ...careful, name: 'Custom' }] }, sent)
  expect(picked()).toBe('always-ask')
  toggle('Read anywhere without asking')
  const copy = profilesSent(sent)[0]!.profiles.at(-1)!
  expect(copy.name).toBe('Custom 2')
  expect(sent.at(-1)).toEqual({ type: 'profiles.setDefault', profile: copy.id })
})

test('Settings’ switches that match no profile show as Custom, picked and Default, and change in place', () => {
  const sent: ClientMessage[] = []
  // From before profiles: commands run without asking, but nothing else, and an SSH host.
  show({ ...asking, autoRunCommands: true, sshHosts: [{ host: 'old.example.com' }] }, sent)
  expect(picked()).toBe('current')
  const row = container.querySelector('[data-profile="current"]')!
  expect(row.textContent).toContain('Custom')
  expect(row.textContent).toContain('Default')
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
  pick('careful')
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
  pick('careful')
  toggle('Allow all')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Allow everything for every space on Careful?')
  act(() => inDialog('Cancel').click())
  await settle()
  expect(sent).toEqual([])
  pick('allow-all')
  click('Make default')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Allow everything for every new space?')
  act(() => inDialog('Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'allow-all' }])
})

test('Make default, Duplicate and New profile', () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  pick('careful')
  click('Make default')
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'careful' }])
  sent.length = 0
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
  pick('careful')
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
  pick('careful')
  const typeInto = (label: string, value: string) =>
    act(() => {
      const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  typeInto('SSH host', ' deploy@build.example.com ')
  typeInto('SSH key (optional)', '~/.ssh/deploy')
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Add')!.click())
  expect(profilesSent(sent).at(-1)!.profiles[0]!.sshHosts).toEqual([{ host: 'old.example.com' }, { host: 'deploy@build.example.com', key: '~/.ssh/deploy' }])
})

test('the switches a new install starts with match no built-in profile, so they show as Custom', () => {
  show(base, [])
  expect(picked()).toBe('current')
  expect(switchOn('Run commands without asking')).toBe(true)
})

test('Allow all hides the switches it overrides and says they’re kept', () => {
  show({ ...base, allowAll: true }, [])
  expect(picked()).toBe('allow-all')
  expect(container.querySelectorAll('[role="switch"]')).toHaveLength(1)
  expect(container.textContent).toContain('are kept, but not used while Allow all is on')
})
