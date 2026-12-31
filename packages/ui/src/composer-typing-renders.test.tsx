// @vitest-environment jsdom
// Typing in the message box draws only the box: the toolbar (the +, the picked mode, the model and permission pickers, with
// their hints and menus) draws again only when what it shows changes, and each key is one commit.
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ComposerToggleInfo, WorkFolder } from '@kothar/core/shared'
import type { ChatView, modelMenu } from './state.ts'
import { draftOf, resetDraftsForTests } from './drafts.ts'

// How often each toolbar part drew, counted by wrapping the real components.
const drawn = { hint: 0, model: 0, chip: 0, mode: 0 }
vi.mock('./controls.tsx', async (load) => {
  const real = await load<typeof import('./controls.tsx')>()
  return { ...real, Hint: (p: Parameters<typeof real.Hint>[0]) => (drawn.hint++, real.Hint(p)) }
})
vi.mock('./chat/model-picker.tsx', async (load) => {
  const real = await load<typeof import('./chat/model-picker.tsx')>()
  return { ...real, ModelPicker: (p: Parameters<typeof real.ModelPicker>[0]) => (drawn.model++, real.ModelPicker(p)) }
})
vi.mock('./chat/permission-chip.tsx', async (load) => {
  const real = await load<typeof import('./chat/permission-chip.tsx')>()
  return { ...real, PermissionChip: (p: Parameters<typeof real.PermissionChip>[0]) => (drawn.chip++, real.PermissionChip(p)) }
})
vi.mock('./chat/mode-picker.tsx', async (load) => {
  const real = await load<typeof import('./chat/mode-picker.tsx')>()
  return { ...real, PlusMenu: (p: Parameters<typeof real.PlusMenu>[0]) => (drawn.mode++, real.PlusMenu(p)) }
})

const { Composer } = await import('./chat/composer.tsx')

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  resetDraftsForTests()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  resetDraftsForTests()
})

const MENU = {
  value: 'fake\nfast',
  choices: [{ engine: 'fake', model: 'fast', name: 'Fast', label: 'Fast', group: 'Fake' }],
  levels: [],
  thinking: undefined,
  runnable: true,
} as unknown as ReturnType<typeof modelMenu>
const CHAT = { id: 'c1', name: 'demo', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle', items: [], draft: '', queue: [] } as unknown as ChatView
const WORK_FOLDER: WorkFolder = { defaultPath: '/w', canSandbox: true }
const PERMISSIONS = { above: [], workFolder: WORK_FOLDER }
const TOGGLES: ComposerToggleInfo[] = [{ extension: 'plan', id: 'plan', label: 'Plan', on: false }]
const send = () => {}
const noop = () => {}
const submit = () => true

let commits = 0
function draw() {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Profiler id="composer" onRender={() => commits++}>
              <Composer
                chat={CHAT}
                connected
                pending={[]}
                unattach={noop}
                attach={async () => {}}
                canSend
                canQueue={false}
                canChange
                steers={false}
                questionWaits={false}
                menu={MENU}
                setModel={noop}
                stop={noop}
                submit={submit}
                interrupt={noop}
                toggles={TOGGLES}
                permissions={PERMISSIONS}
                send={send}
              />
            </Profiler>
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const box = () => container.querySelector<HTMLTextAreaElement>('textarea')!
/** One key as a browser sends it: the input, then the selection moving after it (React's onSelect on keyup). */
function key(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), text)
    box().setSelectionRange(text.length, text.length)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    box().dispatchEvent(new KeyboardEvent('keyup', { key: text.at(-1), bubbles: true }))
  })
}

test('typing draws none of the toolbar again, and each key is one commit', () => {
  draw()
  // The toolbar is all there, so the counts below mean something.
  expect(drawn.model).toBeGreaterThan(0)
  expect(drawn.chip).toBeGreaterThan(0)
  expect(drawn.mode).toBeGreaterThan(0)
  expect(drawn.hint).toBeGreaterThan(2)
  // The first letter turns Send on: its hint may draw once then.
  key('h')
  drawn.hint = drawn.model = drawn.chip = drawn.mode = 0
  commits = 0
  const words = 'ello there, how are you'
  let typed = 'h'
  for (const letter of words) key((typed += letter))
  expect(box().value).toBe('hello there, how are you')
  expect({ ...drawn }).toEqual({ hint: 0, model: 0, chip: 0, mode: 0 })
  expect(commits).toBe(words.length)
})

test('the draft still saves once typing pauses, and Send still turns on and off with the text', () => {
  vi.useFakeTimers()
  try {
    draw()
    const sendButton = () => container.querySelector<HTMLButtonElement>('[data-send-or-stop]')!
    expect(sendButton().disabled).toBe(true)
    key('h')
    key('hi')
    expect(sendButton().disabled).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(JSON.parse(localStorage.getItem('kothar.drafts') ?? '{}')).toEqual({ c1: 'hi' })
    key('h')
    key('')
    expect(sendButton().disabled).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(draftOf('c1')).toBe('')
  } finally {
    vi.useRealTimers()
  }
})
