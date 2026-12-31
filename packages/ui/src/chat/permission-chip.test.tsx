// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { BUILT_IN_PROFILES, PERMISSION_SWITCHES, type ClientMessage, type PermissionProfile, type PermissionSwitch, type WorkFolder } from '@kothar/core/shared'
import { ConfirmDialog } from '../controls.tsx'
import type { ChatView } from '../state.ts'
import { PermissionViewContext } from './waiting-card.ts'
import { formatBinding } from '../shortcuts.ts'
import { switchesSummary } from '@kothar/core/permission-words'
import { chipHint, cycleProfile, looserThanDefault, PermissionChip, permissionProfile, PROFILE_LINES, profileLine, ProfileNotice, shortSwitchesLine } from './permission-chip.tsx'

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

let managed: string[] = []
function show(own: Partial<ChatView>, sent: ClientMessage[], { above = [] as ChatView[], folder = workFolder, disabled = false, others = [] as ChatView[] } = {}) {
  const props = { chat: { ...chat, ...own }, above, workFolder: folder, disabled, send: (m: ClientMessage) => sent.push(m), manage: (profile: string) => managed.push(profile) }
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <PermissionViewContext value={{ chats: [props.chat, ...others], workFolder: folder }}>
              <PermissionChip {...props} />
            </PermissionViewContext>
            <ProfileNotice chat={props.chat} send={props.send} />
            <ConfirmDialog />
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
const setProfile = (profile: string) => ({ type: 'chat.setProfile', chatId: 'c1', profile })
const ALWAYS_ASK = BUILT_IN_PROFILES[0]!.switches
const READ_ONLY = BUILT_IN_PROFILES[1]!.switches
const WITHIN_SPACE = BUILT_IN_PROFILES.find((p) => p.id === 'allow-within-space')!.switches
const every = (on: boolean) => Object.fromEntries(PERMISSION_SWITCHES.map((s) => [s, on])) as Record<PermissionSwitch, boolean>
const careful: PermissionProfile = { id: 'careful', name: 'Careful', switches: { ...every(false), autoRunCommands: true } }
const withCareful: WorkFolder = { ...workFolder, profiles: [careful] }
const view = (own: Partial<ChatView>, above: ChatView[] = [], folder = workFolder) => ({ chat: { ...chat, ...own }, above, workFolder: folder })

describe('permissionProfile', () => {
  test('is the profile the chat was put on, while that profile is there', () => {
    expect(permissionProfile(view({ profile: 'careful', ...careful.switches }, [], withCareful))).toBe('careful')
    expect(permissionProfile(view({ profile: 'read-only', ...READ_ONLY }))).toBe('read-only')
    // A deleted profile isn't named: the switches decide.
    expect(permissionProfile(view({ profile: 'gone', ...careful.switches }))).toBe('custom')
  })

  test('a worker with no switches of its own shows its space’s profile', () => {
    expect(permissionProfile(view({}, [{ ...space, profile: 'careful', ...careful.switches }], withCareful))).toBe('careful')
    expect(permissionProfile(view({ autoFetch: true }, [{ ...space, profile: 'careful', ...careful.switches }], withCareful))).toBe('custom')
  })

  test('without one, matches the switches as they resolve, built in first, then the user’s', () => {
    expect(permissionProfile(view(ALWAYS_ASK))).toBe('always-ask')
    expect(permissionProfile(view({}, [], { ...workFolder, ...READ_ONLY }))).toBe('read-only')
    expect(permissionProfile(view(careful.switches, [], withCareful))).toBe('careful')
    expect(permissionProfile(view({}, [{ ...space, allowAll: true }]))).toBe('allow-all')
    expect(permissionProfile(view(WITHIN_SPACE))).toBe('allow-within-space')
    // A profile saved before Read in the space without asking existed lacks it, and still matches at its default (off).
    const { autoReadInSpace: _, ...saved } = careful.switches
    expect(permissionProfile(view(careful.switches, [], { ...workFolder, profiles: [{ ...careful, switches: saved as typeof careful.switches }] }))).toBe('careful')
    // Out of the box commands run without asking, which no profile here does: an old chat reads Custom.
    expect(permissionProfile(view({}))).toBe('custom')
  })
})

test('switchesSummary sums up what runs without asking', () => {
  expect(switchesSummary(every(false))).toBe('Without asking: edits in the space. Edits elsewhere are refused.')
  expect(switchesSummary({ ...every(false), autoRunCommands: true, autoRead: true }, 2)).toBe('Without asking: edits in the space, commands, reads, 2 SSH hosts. Edits elsewhere are refused.')
  expect(switchesSummary({ allowAll: true })).toContain('Nothing asks first')
  // Outside the sandbox every command asks (permissions.ts decide), so none is said to run.
  expect(switchesSummary({ ...every(false), editAnywhere: true, autoRunCommands: true, autoEnvCommands: true }, 2)).toBe('Without asking: edits in the space. Edits elsewhere ask.')
  expect(switchesSummary({ ...every(false), autoFetch: true, autoMcp: true })).toBe('Without asking: edits in the space, web pages, MCP tools. Edits elsewhere are refused.')
  expect(switchesSummary({ ...every(false), autoRunCommands: true, autoReadInSpace: true })).toBe('Without asking: edits in the space, commands, reads in the space. Edits elsewhere are refused.')
  // Read anywhere covers the space too.
  expect(switchesSummary({ ...every(false), autoRead: true, autoReadInSpace: true })).toBe('Without asking: edits in the space, reads. Edits elsewhere are refused.')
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
    show({ profile: 'careful', ...careful.switches }, sent, { folder: withCareful })
    expect(chip().textContent).toBe('Careful')
    show({ allowAll: true }, sent)
    expect(chip().textContent).toBe('Allow all')
    expect(chip().className).toContain('text-amber')
    // Showing a chat never rewrites its switches: an old chat stays Custom until the user picks.
    expect(sent).toEqual([])
  })

  test('lists the spaces it may message without asking by their names now, and unticking one asks again', () => {
    const sent: ClientMessage[] = []
    const others = [{ ...chat, id: 'c2', name: 'Billing' }, { ...chat, id: 'c3', name: 'Shipping' }]
    const allowed = () => [...document.querySelectorAll<HTMLElement>('[data-may-message]')]
    show(ALWAYS_ASK, sent, { others })
    open()
    expect(allowed()).toEqual([])
    // One that's gone isn't listed.
    show({ ...ALWAYS_ASK, mayMessage: ['c2', 'gone'] }, sent, { others })
    expect(document.querySelector('[data-menu]')!.textContent).toContain('May message without asking')
    expect(allowed().map((row) => [row.getAttribute('aria-checked'), row.textContent])).toEqual([['true', 'BillingUntick to be asked again']])
    act(() => allowed()[0]!.click())
    expect(sent).toEqual([{ type: 'chat.askBeforeMessaging', chatId: 'c1', to: 'c2' }])
  })

  test('its tooltip names the profile, the Switch permissions key (never Shift+Tab), and engines that never ask', () => {
    show({}, [])
    expect(chip().hasAttribute('data-hint')).toBe(true)
    const hint = chipHint('read-only', [], undefined, 'Mod+Shift+P')
    expect(hint).toContain('Permissions in this chat: Read only.')
    expect(hint).toContain(`${formatBinding('Mod+Shift+P')} switches between Always ask and Read only`)
    expect(hint).not.toContain('Shift+Tab')
    // With no keys bound, it names none.
    expect(chipHint('read-only', [], undefined, null)).not.toContain('switches between')
    expect(hint).toContain('Some engines never ask')
    expect(chipHint('careful', [careful])).toContain('Careful. Without asking: edits in the space, commands. Edits elsewhere are refused.')
  })

  test('lists the built-in profiles, then the user’s, and picking one puts this chat on it', () => {
    const sent: ClientMessage[] = []
    show({}, sent, { folder: withCareful })
    open()
    const ids = [...document.querySelectorAll<HTMLElement>('[data-permission-profile]')].map((e) => e.dataset.permissionProfile)
    expect(ids).toEqual(['always-ask', 'read-only', 'allow-within-space', 'allow-all', 'careful', 'custom', 'manage'])
    act(() => item('careful')!.click())
    expect(sent).toEqual([setProfile('careful')])
    sent.length = 0
    pick('read-only')
    expect(sent).toEqual([setProfile('read-only')])
    expect(confirmDialog()).toBeNull()
  })

  test('Allow within space is listed with what it does, picks without a confirm, and names a chat on its switches', () => {
    const sent: ClientMessage[] = []
    show(ALWAYS_ASK, sent)
    open()
    // One short line under its name; the full rules are in the row's tooltip.
    expect(item('allow-within-space')!.textContent).toBe('Allow within spaceRarely asks, edits only in this space')
    act(() => item('allow-within-space')!.click())
    expect(confirmDialog()).toBeNull()
    expect(sent).toEqual([setProfile('allow-within-space')])
    show(WITHIN_SPACE, sent)
    expect(chip().textContent).toBe('Allow within space')
    expect(chipHint('allow-within-space', [], view(WITHIN_SPACE))).toContain('reads outside the space ask')
  })

  test('on Allow all the amber shield takes the ink wash under the pointer like Model and Mode, not a brightness filter (N-03)', () => {
    show({ allowAll: true }, [])
    // A filter left the computed background as it was at rest; the shared amber-chip rule (styles.css) lays the wash.
    expect(chip().dataset.warningChip).toBe('true')
    expect(chip().className).not.toMatch(/brightness/)
    show({}, [])
    expect(chip().dataset.warningChip).toBeUndefined()
  })

  test('with no profiles of the user’s, there’s no Your profiles group', () => {
    show({}, [])
    open()
    expect(document.body.textContent).not.toContain('Your profiles')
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
    expect(sent).toEqual([setProfile('allow-all')])
  })

  test('a Custom chat lists Custom, ticked and not pickable', () => {
    show({}, [])
    open()
    expect(item('custom')!.getAttribute('aria-checked')).toBe('true')
    expect(item('custom')!.hasAttribute('data-disabled')).toBe(true)
  })

  test('Manage profiles… opens Settings with the chat’s profile picked', () => {
    managed = []
    show({}, [])
    pick('manage')
    show({ ...READ_ONLY, profile: 'read-only' }, [])
    pick('manage')
    expect(managed).toEqual(['custom', 'read-only'])
  })

  test('the chip is only a shield, its profile named for screen readers and in a short hint', () => {
    show({ ...READ_ONLY, profile: 'read-only' }, [])
    expect(chip().getAttribute('aria-label')).toBe('Permissions: Read only')
    expect(chip().querySelector('span')!.className).toBe('sr-only')
    expect(chip().className.split(/\s+/)).toEqual(expect.arrayContaining(['size-26', 'place-items-center']))
    expect(chip().querySelector('svg')).not.toBeNull()
  })

  test('the chip is amber only when the chat allows more than a new space would', () => {
    // No default in Settings: Always ask. Always ask is quiet, and so is Read only, which only lets agents look.
    show(ALWAYS_ASK, [])
    expect(chip().className).not.toContain('text-amber')
    expect(looserThanDefault(view(ALWAYS_ASK))).toBe(false)
    show(READ_ONLY, [])
    expect(chip().className).not.toContain('text-amber')
    show(WITHIN_SPACE, [])
    expect(chip().className).toContain('text-amber')
    // With Allow within space as the default for new spaces, a chat on it is quiet, and a stricter one too.
    const roomy: WorkFolder = { ...workFolder, defaultProfile: 'allow-within-space' }
    show(WITHIN_SPACE, [], { folder: roomy })
    expect(chip().className).not.toContain('text-amber')
    show(READ_ONLY, [], { folder: roomy })
    expect(chip().className).not.toContain('text-amber')
    // Allow all is always amber, on a filled background.
    show({ allowAll: true }, [], { folder: roomy })
    expect(chip().className).toContain('bg-warning-bg')
    expect(chip().className).toContain('text-amber')
  })

  test('cycleProfile switches Always ask to Read only and back, never into Allow all', async () => {
    const sent: ClientMessage[] = []
    const cycle = (own: Partial<ChatView>) => {
      sent.length = 0
      cycleProfile({ ...view(own), send: (m) => sent.push(m) })
      return sent
    }
    expect(cycle(ALWAYS_ASK)).toEqual([setProfile('read-only')])
    expect(cycle(READ_ONLY)).toEqual([setProfile('always-ask')])
    expect(cycle({})).toEqual([setProfile('always-ask')])
    expect(cycle({ allowAll: true })).toEqual([setProfile('always-ask')])
    await settle()
    expect(confirmDialog()).toBeNull()
  })

  test('a chat whose profile was deleted says so above the box until OK', () => {
    const sent: ClientMessage[] = []
    show({ ...ALWAYS_ASK, profile: 'always-ask', profileNotice: 'Careful was deleted, so this chat is on Always ask now.' }, sent)
    const notice = container.querySelector<HTMLElement>('[data-profile-notice]')!
    expect(notice.textContent).toContain('Careful was deleted')
    act(() => buttonIn(notice, 'OK').click())
    expect(sent).toEqual([{ type: 'chat.dismissProfileNotice', chatId: 'c1' }])
  })

  test('is disabled for an archived chat, or with no connection', () => {
    show({}, [], { disabled: true })
    expect(chip().disabled).toBe(true)
  })
})

test('the chip reacts to hover on every profile, Allow all included, as the other message-box controls do', () => {
  for (const own of [{}, { allowAll: true }] as Partial<ChatView>[]) {
    show(own, [])
    const cls = chip().getAttribute('class') ?? ''
    // Allow all's amber chip takes the shared amber-chip wash from styles.css ([data-warning-chip]); the rest their own.
    if (own.allowAll) {
      expect(chip().dataset.warningChip).toBe('true')
      continue
    }
    expect(cls).toMatch(/(^|\s)enabled:hover:\S+/)
    expect(cls).toMatch(/(^|\s)data-\[state=open\]:\S+/)
  }
})

describe('the shield menu is four short choices, not a wall of text', () => {
  test('each option has one short line, "Sandboxed." never shows, and the full rules wait in the row’s tooltip', () => {
    for (const p of BUILT_IN_PROFILES) {
      const line = PROFILE_LINES[p.id]!
      expect(line.length, p.id).toBeLessThanOrEqual(40)
      expect(line).not.toContain('Sandboxed')
      // The tooltip never repeats the visible line.
      expect(p.about).not.toBe(line)
    }
    expect(profileLine('careful', [careful])).toBe('Free: commands')
    expect(shortSwitchesLine({ allowAll: true })).toBe('Never asks, can change anything')
    expect(shortSwitchesLine({})).toBe('Edits this space’s files, asks for more')
  })

  test('the open menu shows each short line once, with no "Sandboxed." and no Shift+Tab', () => {
    show({}, [], { folder: withCareful })
    open()
    const menu = document.querySelector('[role="menu"]')!
    expect(menu.textContent).not.toContain('Sandboxed')
    expect(menu.textContent).not.toContain('⇧⇥')
    expect(menu.textContent).not.toContain('Shift+Tab')
    expect(item('read-only')!.textContent).toBe('Read onlyReads your files, edits this space’s')
    expect(item('careful')!.textContent).toBe('CarefulFree: commands')
  })
})
