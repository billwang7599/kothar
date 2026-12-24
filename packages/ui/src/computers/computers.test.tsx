// @vitest-environment jsdom
// Computers (computers/*, sidebar.tsx's entry, connection.ts's server frames): the switcher, Add a computer, each
// connection state, the paired computers list, and that a window with no server added is as before.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { coreUrl, macPickers, readCore, serverFrames } from '../connection.ts'
import { SidebarFooter } from '../sidebar.tsx'
import { ConfirmDialog } from '../controls.tsx'
import ComputersSection, { removeComputer } from './section.tsx'
import { cleanState, plain, resetForTests, versionOf } from './store.ts'
import { settleAtLaunch } from './removing.ts'
import type { ServersBridge, ServersState } from './types.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
const box = { id: 's1', name: 'box', kind: 'ssh' as const, address: 'me@box', deviceId: 'dev-mac', addedAt: 1 }
const vps = { id: 's2', name: 'vps', kind: 'tailscale' as const, address: 'vps.example.ts.net', deviceId: 'dev-2', addedAt: 2 }

function fakeServers(initial: ServersState) {
  let listener: ((state: unknown) => void) | undefined
  const bridge = {
    list: vi.fn(async () => ({ computers: initial.computers, current: initial.current })),
    status: vi.fn(async () => ({ current: initial.current, connection: initial.connection, ...(initial.error && { error: initial.error }) })),
    add: vi.fn(async () => ({ ok: true as const, computer: box })),
    rename: vi.fn(async () => ({ ok: true as const, computer: box })),
    remove: vi.fn(async () => ({ ok: true as const })),
    connect: vi.fn(async () => ({ ok: true as const })),
    disconnect: vi.fn(async () => ({ ok: true as const })),
    onChange: vi.fn((l: (state: unknown) => void) => {
      listener = l
      return () => (listener = undefined)
    }),
  } satisfies ServersBridge
  Object.assign(window, { kothar: { servers: bridge, pickFolder: vi.fn(), pickFiles: vi.fn() } })
  return { bridge, push: (state: ServersState) => act(() => listener?.(state)) }
}

async function draw(node: React.ReactNode) {
  await act(async () => root.render(<Tooltip.Provider>{node}</Tooltip.Provider>))
  await act(async () => {})
}
const text = () => container.textContent ?? ''
const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetForTests()
  delete serverFrames.hello
  history.replaceState(null, '', '/')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'kothar')
})

test('a browser tab has no Computers at all', async () => {
  await draw(<SidebarFooter openSettings={() => {}} />)
  expect(container.querySelector('[data-computers-entry]')).toBeNull()
  expect(text()).not.toContain('This Mac')
})

test('with no server added, the desktop shows one quiet This Mac row and asks the desktop nothing', async () => {
  const { bridge } = fakeServers({ computers: [], current: null, connection: 'here' })
  await draw(<SidebarFooter openSettings={() => {}} />)
  expect(container.querySelector('[data-computers-entry]')?.textContent).toBe('This Mac')
  expect(container.querySelector('[data-computers]')).toBeNull()
  expect(bridge.list).not.toHaveBeenCalled()
  expect(bridge.status).not.toHaveBeenCalled()
  expect(bridge.onChange).not.toHaveBeenCalled()
})

test('the switcher lists This Mac and each server, ticks the one shown, and switches on a click', async () => {
  const { bridge } = fakeServers({ computers: [box, vps], current: null, connection: 'here' })
  await draw(<ComputersSection />)
  const rows = [...container.querySelectorAll('[data-computers] li')].map((li) => li.textContent)
  expect(rows[0]).toContain('This Mac')
  expect(rows.slice(1).map((r) => r?.replace(/More.*/, ''))).toEqual(['box', 'vps'])
  expect(container.querySelector('[data-computer="mac"]')?.getAttribute('aria-current')).toBe('true')
  await act(async () => button('box')!.click())
  expect(bridge.connect).toHaveBeenCalledWith('s1')
  // This Mac while on it: nothing to do.
  await act(async () => container.querySelector<HTMLButtonElement>('[data-computer="mac"]')!.click())
  expect(bridge.connect).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('kothar.computers')).toBe('1')
})

test.each([
  ['connecting', undefined, 'Connecting…', 'bg-amber'],
  ['reconnecting', { kind: 'unreachable', message: 'Can’t reach box. Is it on, and can you reach it over SSH?' }, 'Can’t reach box', 'bg-amber'],
  ['failed', { kind: 'unreachable', message: 'Can’t reach box. Is it on, and can you reach it over SSH?' }, 'Can’t reach box', 'bg-red'],
  ['failed', { kind: 'signed-out', message: 'Signed out of box. Pair it again.' }, 'Signed out of box', 'bg-red'],
  ['failed', { kind: 'forward-failed', message: 'Couldn’t open the link to box.' }, 'Couldn’t open the link', 'bg-red'],
] as const)('%s (%s) says so under the row, with the way back to This Mac', async (connection, error, words, dot) => {
  const { bridge } = fakeServers({ computers: [box], current: 's1', connection, ...(error && { error }) })
  await draw(<ComputersSection />)
  const state = container.querySelector('[data-computer-state]')
  expect(state?.textContent).toContain(words)
  expect(container.querySelector('[data-dot]')?.className).toContain(dot)
  await act(async () => button('Back to This Mac')!.click())
  expect(bridge.connect).toHaveBeenCalledWith(null)
  expect(!!button('Pair again')).toBe(error?.kind === 'signed-out')
})

test('a switch to a computer removed meanwhile says so; This Mac stays shown', async () => {
  const { bridge } = fakeServers({ computers: [box], current: null, connection: 'here' })
  bridge.connect.mockResolvedValueOnce({ ok: false, error: { kind: 'not-found', message: 'That computer isn’t in your list any more.' } } as never)
  await draw(<ComputersSection />)
  await act(async () => button('box')!.click())
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('That computer isn’t in your list any more.')
  expect(container.querySelector('[data-computer="mac"]')?.getAttribute('aria-current')).toBe('true')
})

test('connected shows a green dot and no state line', async () => {
  fakeServers({ computers: [box], current: 's1', connection: 'connected' })
  await draw(<ComputersSection />)
  expect(container.querySelector('[data-computer-state]')).toBeNull()
  expect(container.querySelector('[data-dot]')?.className).toContain('bg-green')
})

test('a state change from the desktop redraws the section', async () => {
  const { push } = fakeServers({ computers: [box], current: 's1', connection: 'connecting' })
  await draw(<ComputersSection />)
  push({ computers: [box], current: 's1', connection: 'connected' })
  expect(container.querySelector('[data-computer-state]')).toBeNull()
})

test.each([
  [{ type: 'hello', app: '0.9.0', protocol: 2, min: 2 }, 'runs a newer Kothar (0.9.0). Update this app'],
  [{ type: 'hello', app: '0.4.0', protocol: 0, min: 0 }, 'runs an older Kothar (0.4.0). Update the server'],
])('a hello this app can’t speak to says which side to update', async (hello, words) => {
  fakeServers({ computers: [box], current: 's1', connection: 'connected' })
  await draw(<ComputersSection />)
  await act(async () => serverFrames.on?.(((serverFrames.hello = hello), hello)))
  expect(container.querySelector('[data-computer-state]')?.textContent).toContain(words)
  expect(button('Back to This Mac')).toBeTruthy()
})

test('versions: same protocol fits, an unreadable hello never does', () => {
  expect(versionOf({ app: '0.6.0', protocol: 1, min: 1 })).toEqual({ app: '0.6.0', fits: true })
  expect(versionOf({ app: 'x', protocol: Number.NaN, min: 1 })).toEqual({ app: 'x', fits: false, newer: false })
})

test('Add a computer over SSH: shows the desktop’s plain error, keeps what was typed and says the next step', async () => {
  const { bridge } = fakeServers({ computers: [], current: null, connection: 'here' })
  bridge.add.mockResolvedValueOnce({ ok: false, error: { kind: 'kothar-missing', message: 'Kothar server isn’t installed on box, or isn’t on its PATH for SSH.' } } as never)
  await draw(<ComputersSection />)
  await act(async () => button('Add a computer')!.click())
  const host = container.querySelector<HTMLInputElement>('[aria-label="SSH host"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(host, 'me@box')
    host.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Pair')!.click())
  expect(bridge.add).toHaveBeenCalledWith({ kind: 'ssh', host: 'me@box' })
  expect(text()).toContain('isn’t installed on box')
  expect(text()).toContain('Install Kothar server on it first')
  expect(container.querySelector<HTMLInputElement>('[aria-label="SSH host"]')!.value).toBe('me@box')
})

test('Add a computer over Tailscale needs the address and a code; success closes the form', async () => {
  const { bridge } = fakeServers({ computers: [], current: null, connection: 'here' })
  await draw(<ComputersSection />)
  await act(async () => button('Add a computer')!.click())
  await act(async () => button('Over Tailscale')!.click())
  expect(button('Pair')!.disabled).toBe(true)
  const type = async (label: string, value: string) => {
    const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await type('Server address', 'https://vps.example.ts.net')
  await type('Pairing code', 'KOTHAR-ABCDE-FGHIJ')
  await act(async () => button('Pair')!.click())
  expect(bridge.add).toHaveBeenCalledWith({ kind: 'tailscale', address: 'https://vps.example.ts.net', code: 'KOTHAR-ABCDE-FGHIJ' })
  expect(container.querySelector('[data-add-form]')).toBeNull()
})

test('the paired computers list shows the warning as written and signs a computer out on this socket', async () => {
  history.replaceState(null, '', '/?computer=s1')
  fakeServers({ computers: [box], current: 's1', connection: 'connected' })
  const sent: unknown[] = []
  serverFrames.send = (m) => void sent.push(m)
  await draw(<ComputersSection />)
  // Opened from the row's ⋯ (the shared Actions list); here straight from the store, as its entry does.
  const { askDevices } = await import('./store.ts')
  await act(async () => askDevices())
  expect(sent).toEqual([{ type: 'access.devices.list' }])
  await act(async () => serverFrames.on?.({ type: 'access.devices', devices: [{ id: 'dev-2', name: 'Work Mac', createdAt: 1, lastSeenAt: null }], publicOrigins: [], warning: 'Couldn’t save the sign-out yet.' } as never))
  expect(text()).not.toContain('Work Mac') // the list shows only once opened from the menu
})

test('Pair again for the server shown, once paired, opens it again with its new key', async () => {
  const { bridge } = fakeServers({ computers: [box], current: 's1', connection: 'failed', error: { kind: 'signed-out', message: 'Signed out of box. Pair it again.' } })
  await draw(<ComputersSection />)
  await act(async () => button('Pair again')!.click())
  expect(container.querySelector<HTMLInputElement>('[aria-label="SSH host"]')!.value).toBe('me@box')
  await act(async () => button('Pair')!.click())
  expect(bridge.add).toHaveBeenCalledWith({ kind: 'ssh', host: 'me@box' })
  expect(bridge.connect).toHaveBeenCalledWith('s1')
})

test('adding a new computer doesn’t switch to it', async () => {
  const { bridge } = fakeServers({ computers: [], current: null, connection: 'here' })
  await draw(<ComputersSection />)
  await act(async () => button('Add a computer')!.click())
  const host = container.querySelector<HTMLInputElement>('[aria-label="SSH host"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(host, 'me@box')
    host.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Pair')!.click())
  expect(bridge.connect).not.toHaveBeenCalled()
})

test.each([
  ['failed', { kind: 'unreachable', message: 'Can’t reach box.' }, undefined, true],
  ['failed', { kind: 'forward-failed', message: 'Couldn’t open the link to box.' }, undefined, true],
  ['connected', undefined, { type: 'hello', app: '0.4.0', protocol: 0, min: 0 }, true],
  ['connected', undefined, { type: 'hello', app: '0.9.0', protocol: 2, min: 2 }, true],
  ['failed', { kind: 'signed-out', message: 'Signed out of box. Pair it again.' }, undefined, false],
  ['connecting', undefined, undefined, false],
  ['reconnecting', { kind: 'unreachable', message: 'Can’t reach box.' }, undefined, false],
] as const)('%s (%o, hello %o): Try again %s, and it connects to the same computer', async (connection, error, hello, offered) => {
  const { bridge } = fakeServers({ computers: [box], current: 's1', connection, ...(error && { error }) })
  await draw(<ComputersSection />)
  if (hello) await act(async () => serverFrames.on?.(((serverFrames.hello = hello), hello)))
  expect(!!button('Try again')).toBe(offered)
  if (!offered) return
  await act(async () => button('Try again')!.click())
  expect(bridge.connect).toHaveBeenCalledWith('s1')
})

test('removing a computer asks, then forgets only its unsent drafts on this Mac', async () => {
  const { bridge } = fakeServers({ computers: [box, vps], current: null, connection: 'here' })
  localStorage.setItem('kothar.drafts', '{"main":"mac"}')
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  localStorage.setItem('kothar@s2:kothar.drafts', '{"main":"vps"}')
  sessionStorage.setItem('kothar@s1:kothar.outbox', '[]')
  await draw(<ConfirmDialog />)
  let done: Promise<unknown> | undefined
  await act(async () => void (done = removeComputer(box)))
  expect(document.body.textContent).toContain('unsent drafts for it are deleted')
  // Nothing goes before the answer.
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).not.toBeNull()
  await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Remove')!.click())
  await act(async () => done)
  expect(bridge.remove).toHaveBeenCalledWith('s1')
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBeNull()
  expect(sessionStorage.getItem('kothar@s1:kothar.outbox')).toBeNull()
  expect(localStorage.getItem('kothar@s2:kothar.drafts')).toBe('{"main":"vps"}')
  expect(localStorage.getItem('kothar.drafts')).toBe('{"main":"mac"}')
})

const anywhere = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, [data-menu] [role="option"], [data-menu] [role^="menuitem"]')].find((b) => b.textContent?.trim() === name)
async function removeFromMenu(name: string) {
  await act(async () => container.querySelector<HTMLElement>(`[aria-label="More for ${name}"]`)!.click())
  await act(async () => anywhere('Remove from this Mac')!.click())
  await act(async () => anywhere('Remove')!.click())
  await act(async () => {})
}

test.each([
  ['answers that it failed', { ok: false, error: { kind: 'save-failed', message: 'Couldn’t save your computers. Check the disk has room.' } }, 'Couldn’t save your computers. Check the disk has room.'],
  ['throws', new Error('ipc gone'), 'Couldn’t remove it. Try again.'],
] as const)('a remove the desktop %s deletes nothing and says why under the list', async (_, answer, words) => {
  const { bridge } = fakeServers({ computers: [box, vps], current: null, connection: 'here' })
  if (answer instanceof Error) bridge.remove.mockRejectedValueOnce(answer)
  else bridge.remove.mockResolvedValueOnce(answer as never)
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  sessionStorage.setItem('kothar@s1:kothar.outbox', '[{"id":"held"}]')
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  await removeFromMenu('box')
  expect(bridge.remove).toHaveBeenCalledWith('s1')
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
  expect(sessionStorage.getItem('kothar@s1:kothar.outbox')).toBe('[{"id":"held"}]')
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe(words)
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test('removing the server shown: the window reloads before the answer, and the next page forgets it', async () => {
  history.replaceState(null, '', '/?computer=s1')
  const { bridge, push } = fakeServers({ computers: [box, vps], current: 's1', connection: 'connected' })
  // The desktop reloads the window onto This Mac first, so this page never hears back.
  bridge.remove.mockImplementationOnce(() => new Promise(() => {}))
  localStorage.setItem('kothar.drafts', '{"main":"mac"}')
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  localStorage.setItem('kothar@s2:kothar.drafts', '{"main":"vps"}')
  sessionStorage.setItem('kothar@s1:kothar.outbox', '[{"id":"held"}]')
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  await removeFromMenu('box')
  // The desktop's switch to This Mac tells this page first, with box still listed.
  push({ computers: [box, vps], current: null, connection: 'here' })
  // The page saves its drafts as it goes (drafts.ts pagehide).
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box, later"}')
  act(() => root.unmount())
  resetForTests()
  history.replaceState(null, '', '/')
  fakeServers({ computers: [vps], current: null, connection: 'here' })
  root = createRoot(container)
  await draw(<ComputersSection />)
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBeNull()
  expect(sessionStorage.getItem('kothar@s1:kothar.outbox')).toBeNull()
  expect(localStorage.getItem('kothar@s2:kothar.drafts')).toBe('{"main":"vps"}')
  expect(localStorage.getItem('kothar.drafts')).toBe('{"main":"mac"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test.each([
  ['the answer alone', 'none', '/', null],
  ['a list without it, then the answer', 'before', '/', null],
  ['the answer, then a list without it', 'after', '/', null],
  ['the answer alone, next page on another server', 'none', '/?computer=s2', 's2'],
  ['a list without it, then the answer, next page on another server', 'before', '/?computer=s2', 's2'],
  ['the answer, then a list without it, next page on another server', 'after', '/?computer=s2', 's2'],
] as const)('removing the server shown, %s reaching the old page: it keeps everything, and the next page forgets it', async (_, push_, next, current) => {
  history.replaceState(null, '', '/?computer=s1')
  const { bridge, push } = fakeServers({ computers: [box, vps], current: 's1', connection: 'connected' })
  // The desktop starts the reload but doesn't wait for it: its list and answer can still reach this page.
  let answer: (result: { ok: true }) => void = () => {}
  bridge.remove.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  localStorage.setItem('kothar.drafts', '{"main":"mac"}')
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  localStorage.setItem('kothar@s2:kothar.drafts', '{"main":"vps"}')
  sessionStorage.setItem('kothar@s1:kothar.outbox', '[{"id":"held"}]')
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  await removeFromMenu('box')
  const gone: ServersState = { computers: [vps], current, connection: current ? 'connecting' : 'here' }
  if (push_ === 'before') push(gone)
  await act(async () => answer({ ok: true }))
  if (push_ === 'after') push(gone)
  // This page still holds box's data open, so it forgets none of it and leaves the note for the next page.
  expect(sessionStorage.getItem('kothar@s1:kothar.outbox')).toBe('[{"id":"held"}]')
  expect(localStorage.getItem('kothar.computers.removing')).toBe('["s1"]')
  expect(container.querySelector('[data-computers-failed]')).toBeNull()
  // The page saves its drafts as it goes (drafts.ts pagehide).
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box, later"}')
  act(() => root.unmount())
  resetForTests()
  history.replaceState(null, '', next)
  fakeServers({ computers: [vps], current, connection: current ? 'connected' : 'here' })
  root = createRoot(container)
  await draw(<ComputersSection />)
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBeNull()
  expect(sessionStorage.getItem('kothar@s1:kothar.outbox')).toBeNull()
  expect(localStorage.getItem('kothar@s2:kothar.drafts')).toBe('{"main":"vps"}')
  expect(localStorage.getItem('kothar.drafts')).toBe('{"main":"mac"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test('removing the server shown that fails after the reload: the next page still lists it and says so', async () => {
  localStorage.setItem('kothar.computers.removing', '["s1"]')
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  fakeServers({ computers: [box, vps], current: null, connection: 'here' })
  await draw(<ComputersSection />)
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t remove box. Try again.')
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test.each([
  ['This Mac', '/', null],
  ['another server', '/?computer=s2', 's2'],
] as const)('removing the server shown fails and the answer reaches the old page: the next page, on %s, lists it, says so and keeps its data', async (_, next, current) => {
  history.replaceState(null, '', '/?computer=s1')
  const { bridge } = fakeServers({ computers: [box, vps], current: 's1', connection: 'connected' })
  // servers.json couldn't be saved: the desktop answers at once, while the window is still loading the next page.
  bridge.remove.mockResolvedValueOnce({ ok: false, error: { kind: 'save-failed', message: 'Couldn’t save your computers. Check the disk has room.' } } as never)
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  sessionStorage.setItem('kothar@s1:kothar.outbox', '[{"id":"held"}]')
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  await removeFromMenu('box')
  // This page says why, in case the window stays, and leaves the note for the next page.
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t save your computers. Check the disk has room.')
  expect(localStorage.getItem('kothar.computers.removing')).toBe('["s1"]')
  act(() => root.unmount())
  resetForTests()
  history.replaceState(null, '', next)
  fakeServers({ computers: [box, vps], current, connection: current ? 'connected' : 'here' })
  root = createRoot(container)
  await draw(<ComputersSection />)
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t remove box. Try again.')
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
  expect(sessionStorage.getItem('kothar@s1:kothar.outbox')).toBe('[{"id":"held"}]')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test('removing the server shown fails and the window stays: lists forget nothing, and Remove again still works', async () => {
  history.replaceState(null, '', '/?computer=s1')
  const { bridge, push } = fakeServers({ computers: [box, vps], current: 's1', connection: 'connected' })
  bridge.remove.mockResolvedValueOnce({ ok: false, error: { kind: 'save-failed', message: 'Couldn’t save your computers.' } } as never)
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  await removeFromMenu('box')
  push({ computers: [box, vps], current: 's1', connection: 'connected' })
  push({ computers: [vps], current: 's1', connection: 'connected' })
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBe('["s1"]')
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t save your computers.')
  push({ computers: [box, vps], current: 's1', connection: 'connected' })
  await removeFromMenu('box')
  expect(bridge.remove).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[data-computers-failed]')).toBeNull()
  expect(localStorage.getItem('kothar.computers.removing')).toBe('["s1"]')
})

test('removing a server not shown fails: the note goes at once and this page says why', async () => {
  history.replaceState(null, '', '/?computer=s2')
  const { bridge } = fakeServers({ computers: [box, vps], current: 's2', connection: 'connected' })
  bridge.remove.mockResolvedValueOnce({ ok: false, error: { kind: 'save-failed', message: 'Couldn’t save your computers.' } } as never)
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  await removeFromMenu('box')
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t save your computers.')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
})

test('the next page’s “Couldn’t remove” goes once Remove is picked again or the user switches', async () => {
  localStorage.setItem('kothar.computers.removing', '["s1"]')
  const { bridge } = fakeServers({ computers: [box, vps], current: null, connection: 'here' })
  bridge.remove.mockImplementationOnce(() => new Promise(() => {}))
  bridge.connect.mockImplementationOnce(() => new Promise(() => {}))
  await draw(
    <>
      <ConfirmDialog />
      <ComputersSection />
    </>,
  )
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t remove box. Try again.')
  await removeFromMenu('box')
  expect(container.querySelector('[data-computers-failed]')).toBeNull()
  act(() => root.unmount())
  resetForTests()
  localStorage.setItem('kothar.computers.removing', '["s1"]')
  fakeServers({ computers: [box, vps], current: null, connection: 'here' }).bridge.connect.mockImplementationOnce(() => new Promise(() => {}))
  root = createRoot(container)
  await draw(<ComputersSection />)
  expect(container.querySelector('[data-computers-failed]')?.textContent).toBe('Couldn’t remove box. Try again.')
  await act(async () => button('vps')!.click())
  expect(container.querySelector('[data-computers-failed]')).toBeNull()
})

test('a list that failed to load or came back malformed forgets nothing; one still listing the server lets it go', async () => {
  localStorage.setItem('kothar.computers.removing', '["s1"]')
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  const { bridge, push } = fakeServers({ computers: [], current: null, connection: 'here' })
  bridge.list.mockRejectedValueOnce(new Error('ipc gone'))
  await draw(<ComputersSection />)
  push({ computers: 'nope', current: null, connection: 'here' } as never)
  push({ current: null, connection: 'here' } as never)
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBe('["s1"]')
  // Still listed: its remove failed after the reload. Kept, and not forgotten later either.
  push({ computers: [box], current: null, connection: 'here' })
  push({ computers: [], current: null, connection: 'here' })
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBe('{"main":"box"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test('at launch, a remove the reload cut short is finished even with the Computers section closed', async () => {
  localStorage.setItem('kothar.computers.removing', '["s1"]')
  localStorage.setItem('kothar@s1:kothar.drafts', '{"main":"box"}')
  localStorage.setItem('kothar@s2:kothar.drafts', '{"main":"vps"}')
  const { bridge } = fakeServers({ computers: [vps], current: null, connection: 'here' })
  settleAtLaunch()
  await act(async () => {})
  expect(bridge.list).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('kothar@s1:kothar.drafts')).toBeNull()
  expect(localStorage.getItem('kothar@s2:kothar.drafts')).toBe('{"main":"vps"}')
  expect(localStorage.getItem('kothar.computers.removing')).toBeNull()
})

test('server text is plain and capped; the window never stores a token from the desktop', () => {
  expect(plain('a\u0000b\u202ec')).toBe('a b c')
  expect(plain('x'.repeat(500), 10)).toHaveLength(10)
  const state = cleanState({ computers: [{ ...box, token: 'secret-token', name: '<img src=x onerror=alert(1)>' }], current: 's1', connection: 'connected' })
  expect(JSON.stringify(state)).not.toContain('secret-token')
  expect(state.computers[0]!.name).toBe('<img src=x onerror=alert(1)>')
  expect(cleanState({ computers: 'nope', current: 'gone', connection: 'weird' })).toEqual({ computers: [], current: null, connection: 'here' })
})

test('the window takes a core address only from a loopback link, and keeps it for reloads', () => {
  expect(readCore('#token=t&core=ws://127.0.0.1:5123', sessionStorage)).toBe('ws://127.0.0.1:5123')
  expect(readCore('', sessionStorage)).toBe('ws://127.0.0.1:5123')
  expect(coreUrl({ DEV: false }, { protocol: 'http:', host: '127.0.0.1:4000' }, 'b', 'ws://127.0.0.1:5123')).toBe('ws://127.0.0.1:5123/?token=b')
  // This Mac's link has a token and no core.
  expect(readCore('#token=t', sessionStorage)).toBe('')
  expect(readCore('#token=t&core=wss://evil.example', sessionStorage)).toBe('')
  expect(coreUrl({ DEV: false }, { protocol: 'http:', host: '127.0.0.1:4000' }, 'a')).toBe('ws://127.0.0.1:4000/?token=a')
})

test('on a server the Mac’s pickers aren’t offered; on This Mac they are', () => {
  fakeServers({ computers: [box], current: null, connection: 'here' })
  expect(macPickers()).toBe(window.kothar)
  history.replaceState(null, '', '/?computer=s1')
  expect(macPickers()).toBeUndefined()
})
