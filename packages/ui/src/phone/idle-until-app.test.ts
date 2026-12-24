// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { idleHeld, resetIdleGate } from '../idle-gate.ts'
import { late } from '../late.ts'
import { holdIdleUntilApp } from './idle-until-app.ts'

const fakeRoot = () => {
  const drawn: unknown[] = []
  const root = { render: (node: unknown) => void drawn.push(node), unmount: vi.fn() } as unknown as Root
  return { root, drawn }
}

afterEach(() => {
  resetIdleGate()
  vi.unstubAllGlobals()
})

it("holds a phone's idle fetches through the pairing screen and lets go once the app is drawn", async () => {
  // Idle callbacks run when the test says, as a browser runs them when it's idle.
  const idle: (() => void)[] = []
  vi.stubGlobal('requestIdleCallback', (run: () => void) => idle.push(run))
  const runIdle = () => idle.splice(0).forEach((run) => run())
  const { root, drawn } = fakeRoot()
  const app = createElement('main')
  const phoneRoot = holdIdleUntilApp(root, app)
  // A late module made in the same task, as main.tsx's imports make theirs.
  const load = vi.fn(async () => 'settings')
  late(load, { idle: true })
  expect(idleHeld()).toBe(true)

  // The pairing screen, then the out-of-reach one: drawn, and nothing fetched however idle the page is.
  phoneRoot.render(createElement('form'))
  phoneRoot.render(createElement('p'))
  runIdle()
  runIdle()
  expect(load).not.toHaveBeenCalled()
  expect(drawn).toHaveLength(2)

  // Paired: the app draws and the idle fetch goes ahead as it does on the computer.
  phoneRoot.render(app)
  expect(idleHeld()).toBe(false)
  expect(drawn.at(-1)).toBe(app)
  runIdle()
  expect(load).toHaveBeenCalledTimes(1)
  // Drawn again (a later check finds it still paired): nothing more to let go.
  phoneRoot.render(app)
  expect(idleHeld()).toBe(false)
})

it('lets go when the root is unmounted before pairing, and leaves other holds alone', async () => {
  const { holdIdle } = await import('../idle-gate.ts')
  const intro = holdIdle()
  const { root } = fakeRoot()
  const phoneRoot = holdIdleUntilApp(root, createElement('main'))
  phoneRoot.unmount()
  expect(root.unmount).toHaveBeenCalled()
  // The other hold still stands.
  expect(idleHeld()).toBe(true)
  intro()
  expect(idleHeld()).toBe(false)
})
