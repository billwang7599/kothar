// @vitest-environment jsdom
// `/plan fix it` sent before other agents' commands have loaded (a slow link, a paste and Enter, a restored draft), or
// after their load failed: it waits in the message box, and never reaches the agent as typed, without Plan.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ComposerToggleInfo } from '@kothar/core/shared'
import type { SlashSkill } from './chat/slash-skills.tsx'
import type { ChatView, modelMenu } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Holds back the commands' file, and only that one.
const commands = vi.hoisted(() => ({ loads: 0, gate: (): Promise<unknown> => Promise.resolve() }))
vi.mock('./late.ts', async (original) => {
  const real = await original<typeof import('./late.ts')>()
  const late: typeof real.late = (load, options) =>
    real.late(String(load).includes('known-commands') ? () => (commands.loads++, commands.gate().then(load)) : load, options)
  return { ...real, late }
})

let root: Root
let container: HTMLElement
beforeEach(() => {
  localStorage.clear()
  // Each test starts with nothing loaded.
  vi.resetModules()
  commands.loads = 0
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const MENU = { value: undefined, choices: [], levels: [], thinking: undefined, runnable: true } as unknown as ReturnType<typeof modelMenu>
const CHAT = { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView
const PLAN: ComposerToggleInfo = { extension: 'plan', id: 'plan', label: 'Plan first', on: false, command: 'plan' }

async function open({ skills = [], toggles = [PLAN] }: { skills?: SlashSkill[]; toggles?: ComposerToggleInfo[] } = {}) {
  const { Composer, knownCommands } = await import('./chat/composer.tsx')
  const { setToastSink } = await import('./controls.tsx')
  const toasts: string[] = []
  setToastSink((toast) => toasts.push(toast.message))
  const submit = vi.fn((_text: string, _steer?: boolean, _modes?: string[]) => true)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Composer
              chat={CHAT}
              connected
              pending={[]}
              unattach={() => {}}
              attach={async () => {}}
              canSend
              canQueue={false}
              canChange
              steers={false}
              questionWaits={false}
              menu={MENU}
              setModel={() => {}}
              stop={() => {}}
              submit={submit}
              interrupt={() => {}}
              toggles={toggles}
              send={() => {}}
              commands={skills}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  return { submit, toasts, knownCommands }
}
const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
const paste = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
const enter = () => act(() => void box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
const NOT_READY = 'Plan isn’t ready yet. Your message is still here; try again in a moment.'
const IN_PLAN = [['fix it', false, ['plan\nplan']]]

test('before the commands are in, it waits in the box and says so; then Enter sends it in Plan', async () => {
  let arrive = () => {}
  commands.gate = () => new Promise<void>((done) => (arrive = done))
  const { submit, toasts, knownCommands } = await open()
  for (const text of ['/plan', '/plan fix it']) {
    paste(text)
    enter()
    expect([submit.mock.calls, box().value]).toEqual([[], text])
  }
  expect(toasts).toEqual([NOT_READY, NOT_READY])
  expect(commands.loads).toBe(1)
  arrive()
  await act(() => knownCommands.start())
  enter()
  expect([submit.mock.calls, box().value]).toEqual([IN_PLAN, ''])
})

test('after the load failed, it waits too, and Enter loads them again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  commands.gate = () => Promise.reject(new Error('gone'))
  const { submit, toasts, knownCommands } = await open()
  paste('/plan fix it')
  // Tried once more by itself, then given up.
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect([commands.loads, knownCommands.state().failed]).toEqual([2, true])
  commands.gate = () => Promise.resolve()
  enter()
  expect([submit.mock.calls, box().value, toasts, commands.loads]).toEqual([[], '/plan fix it', [NOT_READY], 3])
  await act(() => knownCommands.start())
  enter()
  expect(submit.mock.calls).toEqual(IN_PLAN)
})

test.each([
  ['a skill named plan', '/plan fix it', { skills: [{ name: 'plan', description: 'My own planner' }] }],
  ['Plan off for the chat', '/plan fix it', { toggles: [] }],
  ['another word', '/planets and moons', {}],
])('not held back while they load: %s', async (_what, text, more) => {
  commands.gate = () => new Promise(() => {})
  const { submit, toasts } = await open(more)
  paste(text)
  enter()
  expect([submit.mock.calls, toasts]).toEqual([[[text, false]], []])
})
