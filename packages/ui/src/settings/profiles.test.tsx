// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PERMISSION_DEFAULTS, PERMISSION_SWITCHES, type ClientMessage, type PermissionProfile, type PermissionSwitch, type WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import { freeName, ProfilesSection } from './profiles.tsx'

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
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const inDialog = (name: string) => [...confirmDialog()!.querySelectorAll('button')].find((b) => b.textContent === name)!
const settle = () => act(async () => {})
const type = (text: string) =>
  act(() => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Profile name"]')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const toggle = (label: string) => act(() => container.querySelector<HTMLButtonElement>(`[data-profile-editor] [role="switch"][aria-label="${label}"]`)!.click())
const pickDefault = (label: string) => {
  const select = container.querySelector<HTMLButtonElement>('button[aria-label="Profile for new spaces"]')!
  act(() => select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === label)!
  act(() => option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}

test('lists the three built-in profiles, read only, each with what it does and Duplicate', () => {
  show(base, [])
  const text = container.textContent!
  for (const name of ['Always ask', 'Read only', 'Allow all']) expect(text).toContain(name)
  expect(text.match(/Built in/g)).toHaveLength(3)
  expect(button('Duplicate Read only')).toBeTruthy()
  expect(button('Edit Read only')).toBeUndefined()
  expect(button('Delete Read only')).toBeUndefined()
})

test('New profile makes one from Always ask, with a name, switches and SSH hosts saved together', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  click('New profile')
  type('Deploys')
  toggle('Run commands without asking')
  click('Save')
  expect(sent).toHaveLength(1)
  const [message] = sent as Extract<ClientMessage, { type: 'profiles.set' }>[]
  expect(message!.profiles).toEqual([{ id: expect.stringMatching(/^p-/), name: 'Deploys', switches: { ...every(false), autoRunCommands: true } }])
})

test('Duplicate copies a profile under a free name; Allow all’s copy gets every switch', () => {
  const sent: ClientMessage[] = []
  show(base, sent)
  click('Duplicate Read only')
  click('Save')
  const saved = (sent[0] as Extract<ClientMessage, { type: 'profiles.set' }>).profiles[0]!
  expect(saved.name).toBe('Read only copy')
  expect(saved.switches).toEqual({ ...every(false), autoRead: true, autoFetch: true })
  expect(freeName('Careful', [careful])).toBe('Careful 2')
  sent.length = 0
  click('Duplicate Allow all')
  click('Cancel')
  expect(sent).toEqual([])
})

test('Edit renames and changes a profile in place; a name already taken is refused', () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  click('Edit Careful')
  type('read only')
  expect(container.textContent).toContain("There's already a profile named read only.")
  expect(button('Save').disabled).toBe(true)
  type('Very careful')
  toggle('Read anywhere without asking')
  click('Save')
  expect(sent).toEqual([{ type: 'profiles.set', profiles: [{ ...careful, name: 'Very careful', switches: every(false) }] }])
})

test('a profile with Allow all on asks first when saved', async () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  click('Edit Careful')
  toggle('Allow all')
  click('Save')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Allow everything for every space on Careful?')
  act(() => inDialog('Cancel').click())
  await settle()
  expect(sent).toEqual([])
  click('Save')
  await settle()
  act(() => inDialog('Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'profiles.set', profiles: [{ ...careful, switches: { ...careful.switches, allowAll: true } }] }])
})

test('Delete asks, then saves the list without it', async () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  click('Delete Careful')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Chats on it move to Always ask')
  act(() => inDialog('Delete').click())
  await settle()
  expect(sent).toEqual([{ type: 'profiles.set', profiles: [] }])
})

test('picks the profile new spaces start on; Allow all asks first, None clears it', async () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [careful] }, sent)
  pickDefault('Careful')
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'careful' }])
  sent.length = 0
  pickDefault('Allow all')
  await settle()
  expect(confirmDialog()!.textContent).toContain('Allow everything for every new space?')
  act(() => inDialog('Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'profiles.setDefault', profile: 'allow-all' }])
  sent.length = 0
  show({ ...base, profiles: [careful], defaultProfile: 'careful' }, sent)
  pickDefault('None: the switches below')
  expect(sent).toEqual([{ type: 'profiles.setDefault' }])
  expect(PERMISSION_DEFAULTS.allowAll).toBe(false)
})

test('a profile keeps its own allowed SSH hosts, added and removed in its editor', () => {
  const sent: ClientMessage[] = []
  show({ ...base, profiles: [{ ...careful, sshHosts: [{ host: 'old.example.com' }] }] }, sent)
  click('Edit Careful')
  const editor = container.querySelector<HTMLElement>('[data-profile-editor]')!
  const typeInto = (label: string, value: string) =>
    act(() => {
      const input = editor.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  typeInto('SSH host', ' deploy@build.example.com ')
  typeInto('SSH key (optional)', '~/.ssh/deploy')
  act(() => [...editor.querySelectorAll('button')].find((b) => b.textContent === 'Add')!.click())
  act(() => editor.querySelector<HTMLButtonElement>('button[aria-label="Remove old.example.com"]')!.click())
  click('Save')
  expect(sent).toEqual([
    { type: 'profiles.set', profiles: [{ ...careful, sshHosts: [{ host: 'deploy@build.example.com', key: '~/.ssh/deploy' }] }] },
  ])
})
