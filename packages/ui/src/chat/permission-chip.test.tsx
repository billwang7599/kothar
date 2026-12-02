// @vitest-environment jsdom
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { ClientMessage, WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import { usePanelTab, usePermissionShown } from '../panel-tab.ts'
import type { ChatView } from '../state.ts'
import { BUILT_IN_PROFILES, chipHint, cycleProfile, PermissionChip, permissionProfile, switchMessages } from './permission-chip.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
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
  status: 'idle',
  items: [],
  draft: '',
  queue: [],
}
const space: ChatView = { ...chat, id: 's1', name: 'Payments' }

let revealed: { tab: string; permission: string | null } = { tab: '', permission: null }
function Watch() {
  const tab = usePanelTab()
  const permission = usePermissionShown()
  useEffect(() => {
    revealed = { tab, permission }
  }, [tab, permission])
  return null
}

function show(own: Partial<ChatView>, sent: ClientMessage[], { above = [] as ChatView[], folder = workFolder, disabled = false } = {}) {
  const props = { chat: { ...chat, ...own }, above, workFolder: folder, disabled, send: (m: ClientMessage) => sent.push(m) }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <PermissionChip {...props} />
            <ConfirmDialog />
            <Watch />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const chip = () => container.querySelector<HTMLButtonElement>('[data-permission-chip]')!
const open = () => act(() => void chip().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const item = (id: string) => document.querySelector<HTMLElement>(`[data-permission-profile="${id}"]`)
const pick = (id: string) => {
  open()
  act(() => item(id)!.click())
}
const confirmDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')
const buttonIn = (scope: ParentNode, name: string) =>
  [...scope.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement
const settle = () => act(async () => {})
const set = (name: string, enabled?: boolean) => ({ type: 'chat.setPermission', chatId: 'c1', name, ...(enabled !== undefined && { enabled }) })
const ALWAYS_ASK = BUILT_IN_PROFILES['always-ask'].switches
const READ_ONLY = BUILT_IN_PROFILES['read-only'].switches

describe('permissionProfile', () => {
  test('reads the switches as they resolve: the chat, the chats above it, then Settings', () => {
    expect(permissionProfile([ALWAYS_ASK], workFolder)).toBe('always-ask')
    expect(permissionProfile([READ_ONLY], workFolder)).toBe('read-only')
    // Settings' own values count: a chat following Settings that already ask for everything reads Always ask.
    expect(permissionProfile([{}], { ...workFolder, ...READ_ONLY })).toBe('read-only')
    // The chat's own value wins over the space's.
    expect(permissionProfile([{ autoRead: false, autoFetch: false }, READ_ONLY], workFolder)).toBe('always-ask')
    expect(permissionProfile([{}, { allowAll: true }], workFolder)).toBe('allow-all')
  })

  test('is Custom when the switches match no profile, as a chat on the old defaults does', () => {
    // Out of the box commands run without asking, which neither Always ask nor Read only does.
    expect(permissionProfile([{}], workFolder)).toBe('custom')
    expect(permissionProfile([{ ...READ_ONLY, editAnywhere: true }], workFolder)).toBe('custom')
  })
})

describe('switchMessages', () => {
  test('sets only what differs from what the chat would get anyway, and clears its own values that match it', () => {
    expect(switchMessages(READ_ONLY, chat, [], workFolder)).toEqual([set('autoRunCommands', false)])
    expect(switchMessages(ALWAYS_ASK, { ...chat, autoNetworkCommands: true, allowAll: true }, [], workFolder)).toEqual([
      set('allowAll'),
      set('autoRunCommands', false),
      set('autoNetworkCommands'),
      set('autoFetch', false),
      set('autoRead', false),
    ])
  })

  test('sets a value here when the space above it says otherwise, and never touches Settings', () => {
    const readOnlySpace = { ...space, ...READ_ONLY }
    expect(switchMessages(READ_ONLY, chat, [readOnlySpace], workFolder)).toEqual([])
    expect(switchMessages(ALWAYS_ASK, chat, [readOnlySpace], workFolder)).toEqual([set('autoFetch', false), set('autoRead', false)])
  })
})

describe('the permission chip', () => {
  test('says the chat’s profile, Custom for switches matching none, and Allow all in amber', () => {
    const sent: ClientMessage[] = []
    show(ALWAYS_ASK, sent)
    expect(chip().textContent).toBe('Always ask')
    expect(chip().getAttribute('aria-label')).toBe('Permissions: Always ask')
    show(READ_ONLY, sent)
    expect(chip().textContent).toBe('Read only')
    show({}, sent)
    expect(chip().textContent).toBe('Custom')
    show({ allowAll: true }, sent)
    expect(chip().textContent).toBe('Allow all')
    expect(chip().className).toContain('text-amber')
    // Showing a chat never rewrites its switches: an old chat stays Custom until the user picks.
    expect(sent).toEqual([])
  })

  test('its tooltip names the profile, Shift+Tab, and engines that never ask', () => {
    show({}, [])
    expect(chip().hasAttribute('data-hint')).toBe(true)
    const hint = chipHint('read-only')
    expect(hint).toContain('Permissions in this chat: Read only.')
    expect(hint).toContain('Shift+Tab in the message box switches between Always ask and Read only')
    expect(hint).toContain('such as pi, never ask')
  })

  test('picking Read only sets the chat’s switches, for this chat only', () => {
    const sent: ClientMessage[] = []
    show({}, sent)
    pick('read-only')
    expect(sent).toEqual([set('autoRunCommands', false)])
    expect(confirmDialog()).toBeNull()
  })

  test('Allow all still asks first, and Cancel changes nothing', async () => {
    const sent: ClientMessage[] = []
    show(ALWAYS_ASK, sent)
    pick('allow-all')
    expect(confirmDialog()!.textContent).toContain('Allow everything in Payments API?')
    act(() => buttonIn(confirmDialog()!, 'Cancel').click())
    await settle()
    expect(sent).toEqual([])
    pick('allow-all')
    act(() => buttonIn(confirmDialog()!, 'Allow all').click())
    await settle()
    expect(sent).toEqual([set('allowAll', true)])
  })

  test('a Custom chat lists Custom, ticked and not pickable, and Always ask replaces it', () => {
    const sent: ClientMessage[] = []
    show({}, sent)
    open()
    expect(item('custom')!.textContent).toContain('✓')
    expect(item('custom')!.hasAttribute('data-disabled')).toBe(true)
    act(() => item('always-ask')!.click())
    expect(sent).toEqual([set('autoRunCommands', false), set('autoFetch', false), set('autoRead', false)])
  })

  test('Every switch… opens the chat’s Permissions in the General tab', () => {
    show({}, [])
    pick('more')
    expect(revealed).toEqual({ tab: 'general', permission: 'first' })
  })

  test('cycleProfile switches Always ask to Read only and back, never into Allow all', async () => {
    // Applies what cycleProfile sends to the chat, as the core would, and says the profile it ends on.
    const cycle = (own: Partial<ChatView>) => {
      const sent: ClientMessage[] = []
      const before = { ...chat, ...own }
      cycleProfile({ chat: before, above: [], workFolder, send: (m) => sent.push(m) })
      const after: Partial<ChatView> = { ...before }
      for (const m of sent) if (m.type === 'chat.setPermission') after[m.name] = m.enabled
      return permissionProfile([after], workFolder)
    }
    expect(cycle(ALWAYS_ASK)).toBe('read-only')
    expect(cycle(READ_ONLY)).toBe('always-ask')
    expect(cycle({})).toBe('always-ask')
    // From Allow all it goes to Always ask, turning Allow all off without asking.
    expect(cycle({ ...READ_ONLY, allowAll: true })).toBe('always-ask')
    await settle()
    expect(confirmDialog()).toBeNull()
  })

  test('is disabled for an archived chat, or with no connection', () => {
    show({}, [], { disabled: true })
    expect(chip().disabled).toBe(true)
  })
})
