// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ClientMessage, ContextItem, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from './controls.tsx'
import { ALLOW_ALL_ON, EDIT_IN_PLACE_WARNING, FolderModeRow, Permissions } from './context-panel.tsx'
import { PermissionsPage } from './settings/work-folder.tsx'
import type { PageProps } from './settings/types.ts'
import { PermissionPrompt } from './chat/permission.tsx'
import type { ChatView, Permission } from './state.ts'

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

const workFolder: WorkFolder = { defaultPath: '/garage/work', canSandbox: true }
const chat: ChatView = {
  id: 'c1',
  name: 'Payments API',
  folders: [],
  files: [],
  engine: 'fake',
  archived: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'waiting',
  items: [],
  draft: '',
  queue: [],
}

function show(node: ReactNode) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            {node}
            <ConfirmDialog />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const settings = (folder: WorkFolder, sent: ClientMessage[]) =>
  show(<PermissionsPage {...({ workFolder: folder, connected: true, send: (m: ClientMessage) => sent.push(m) } as unknown as PageProps)} />)
const chatTab = (own: Partial<ChatView>, sent: ClientMessage[]) =>
  show(<Permissions chat={{ ...chat, ...own }} above={[]} workFolder={workFolder} disabled={false} send={(m) => sent.push(m)} />)

const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const buttonIn = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement
const settle = () => act(async () => {})
const pickInChat = (value: 'On' | 'Off') => {
  const select = container.querySelector<HTMLButtonElement>('button[aria-label="Allow all"]')!
  act(() => select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === value)!
  act(() => option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}
const labelsInOrder = () => [...container.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label'))

test('Settings asks before Allow all turns on, starting on Cancel, and Cancel leaves it off', async () => {
  const sent: ClientMessage[] = []
  settings(workFolder, sent)
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow all"]')!.click())
  expect(confirmDialog()!.textContent).toContain('Allow everything for every space and worker?')
  expect(document.activeElement?.textContent).toBe('Cancel')
  act(() => buttonIn(confirmDialog()!, 'Cancel').click())
  await settle()
  expect(sent).toEqual([])
})

test('Settings turns Allow all on once the confirm says yes, and off without asking', async () => {
  const sent: ClientMessage[] = []
  settings(workFolder, sent)
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow all"]')!.click())
  act(() => buttonIn(confirmDialog()!, 'Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'permission.setDefault', name: 'allowAll', enabled: true }])
  settings({ ...workFolder, allowAll: true }, sent)
  expect(container.textContent).toContain(ALLOW_ALL_ON)
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Allow all"]')!.click())
  await settle()
  expect(confirmDialog()).toBeNull()
  expect(sent.at(-1)).toEqual({ type: 'permission.setDefault', name: 'allowAll', enabled: false })
})

test('Settings puts Allow all in its own group below the everyday switches', () => {
  settings(workFolder, [])
  // The switches only: the Profiles section above them names Allow all too.
  const labels = [...container.querySelectorAll('[role="switch"]')].map((el) => el.getAttribute('aria-label'))
  expect(labels.indexOf('Allow all')).toBeGreaterThan(labels.indexOf('Run commands without asking'))
  expect(container.querySelector('section[aria-label="Skip every check"] [aria-label="Allow all"]')).not.toBeNull()
  expect(container.querySelector('section[aria-label="Skip every check"]')!.textContent).not.toContain(ALLOW_ALL_ON)
})

test("a chat's Permissions tab asks before Allow all turns on, and Cancel leaves it off", async () => {
  const sent: ClientMessage[] = []
  chatTab({}, sent)
  pickInChat('On')
  expect(confirmDialog()!.textContent).toContain('Allow everything in Payments API?')
  act(() => buttonIn(confirmDialog()!, 'Cancel').click())
  await settle()
  expect(sent).toEqual([])
  pickInChat('On')
  act(() => buttonIn(confirmDialog()!, 'Allow all').click())
  await settle()
  expect(sent).toEqual([{ type: 'chat.setPermission', chatId: 'c1', name: 'allowAll', enabled: true }])
})

test("a chat's Permissions tab turns Allow all off without asking, and lists it last", async () => {
  const sent: ClientMessage[] = []
  chatTab({}, sent)
  const labels = labelsInOrder()
  expect(labels.indexOf('Allow all')).toBeGreaterThan(labels.indexOf('Allowed SSH hosts'))
  chatTab({ allowAll: true }, sent)
  expect(container.textContent).toContain(ALLOW_ALL_ON)
  pickInChat('Off')
  await settle()
  expect(confirmDialog()).toBeNull()
  expect(sent).toEqual([{ type: 'chat.setPermission', chatId: 'c1', name: 'allowAll' }])
})

test('an approval card shows Deny as a default button, not a red one', () => {
  const permission: Permission = { requestId: 'r1', name: 'Bash', toolKind: 'shell', summary: 'ls', input: {}, outcome: 'pending' }
  show(<PermissionPrompt permission={permission} chat={chat} connected send={() => {}} />)
  expect(buttonIn(container, 'Approve').className).toContain('bg-accent')
  expect(buttonIn(container, 'Deny').className).not.toContain('text-red')
})

test('a plain folder on Edit in place warns inline that its edits can’t be undone', () => {
  const item = { path: '/projects/assets', enabled: true } as ContextItem
  const row = (mode: 'edit' | 'copy' | 'readOnly', blocked?: string) =>
    show(<FolderModeRow item={{ ...item, ...(blocked && { blocked }) }} mode={mode} chatId="c1" disabled={false} send={() => {}} />)
  row('edit')
  expect(container.textContent).toContain(EDIT_IN_PLACE_WARNING)
  row('copy')
  expect(container.textContent).not.toContain(EDIT_IN_PLACE_WARNING)
  row('edit', 'it’s inside the garage')
  expect(container.textContent).not.toContain(EDIT_IN_PLACE_WARNING)
})
