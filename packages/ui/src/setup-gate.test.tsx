// @vitest-environment jsdom
// Whether the window opens on setup: the intro plays once per launch, but a reload while the main folder's setup isn't
// done still opens setup (on Pick your AI), never Home.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ChatInfo, EngineInfo, FirstRunState } from '@kothar/core/shared'
import { useSetupGate, type SetupKnown } from './setup-gate.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement

beforeEach(() => {
  sessionStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const ready = { id: 'fake', name: 'Fake', enabled: true, installed: true, signedIn: true } as EngineInfo
const home = { id: 'main', name: 'Home', extension: 'home' } as unknown as ChatInfo
const space = { id: 'c1', name: 'Site' } as unknown as ChatInfo
const unloaded: SetupKnown = { loaded: false, engines: [], accounts: [], chats: [], setup: undefined }
const loaded = (change: Partial<SetupKnown> = {}): SetupKnown => ({ loaded: true, engines: [ready], accounts: [], chats: [home], setup: undefined, ...change })

const hook: { current?: ReturnType<typeof useSetupGate> } = {}
function Probe({ known }: { known: SetupKnown }) {
  hook.current = useSetupGate(known)
  return null
}
const draw = (known: SetupKnown) => act(() => root.render(<Probe known={known} />))
const reloaded = () => sessionStorage.setItem('kothar.intro.played', 'true')

test('a new launch opens on the intro from its first frame, before the core answers', () => {
  draw(unloaded)
  expect(hook.current!).toMatchObject({ open: true, start: 'intro' })
})

test('a reload in the middle of setup opens setup on Pick your AI once the core says it is not done', () => {
  reloaded()
  draw(unloaded)
  // Nothing known yet: the window doesn't guess.
  expect(hook.current!.open).toBe(false)
  draw(loaded())
  expect(hook.current!).toMatchObject({ open: true, start: 'ai' })
})

test('it waits for the engines, as the intro does, so an empty list never counts as not set up', () => {
  reloaded()
  draw(loaded({ engines: [] }))
  expect(hook.current!.open).toBe(false)
  draw(loaded({ chats: [home, space] }))
  // Set up after all (an engine is ready and there's a space): straight to the app.
  expect(hook.current!.open).toBe(false)
})

test('a reload once setup is done opens the app, and a closed setup stays closed as more arrives', () => {
  reloaded()
  draw(loaded({ setup: { done: true } satisfies FirstRunState }))
  expect(hook.current!.open).toBe(false)

  sessionStorage.clear()
  act(() => root.unmount())
  root = createRoot(host)
  reloaded()
  draw(loaded())
  expect(hook.current!.open).toBe(true)
  act(() => hook.current!.setOpen(false))
  draw(loaded({ chats: [home] }))
  expect(hook.current!.open).toBe(false)
})
