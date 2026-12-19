// @vitest-environment jsdom
// Key hints: read from the live keymap, so remapped keys show as remapped and unbound ones go; each hint does what its
// keys do. A space's empty chat shows only the first, the palette, which reaches the rest.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { EmptyChat } from './chat/empty-chat.tsx'
import { KeyHints } from './key-hints.tsx'
import { formatBinding, registerShortcut, reloadShortcuts, setBinding, useShortcuts, type ShortcutHandlers } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function Keys({ handlers }: { handlers: ShortcutHandlers }) {
  useShortcuts(handlers)
  return null
}

// The full row (KeyHints), or a chat's empty state (where: 'space' or 'home').
function render(handlers: ShortcutHandlers = {}, where: 'row' | 'space' | 'home' = 'row') {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Keys handlers={handlers} />
            {where === 'row' ? <KeyHints /> : <EmptyChat chatId="c1" name="Site" home={where === 'home'} connected />}
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const hints = () =>
  [...host.querySelectorAll('[data-key-hint]')].map((li) => `${li.querySelector('kbd')!.textContent} ${li.querySelector('span')!.textContent}`)
const hint = (id: string) => host.querySelector<HTMLButtonElement>(`[data-key-hint="${id}"] button`)!

test('the row shows the palette first, then search, new space and the full list, with their real keys', () => {
  render()
  const expected = [
    `${formatBinding('Mod+P')} Commands`,
    `${formatBinding('Mod+O')} Search chats`,
    `${formatBinding('Mod+N')} New space`,
    `${formatBinding('Mod+/')} All shortcuts`,
  ]
  expect(hints()).toEqual(expected)
  // A space's empty chat is calm: only the palette's key, the one that reaches every other. Home shows none.
  render({}, 'space')
  expect(hints()).toEqual([expected[0]])
  render({}, 'home')
  expect(hints()).toEqual([])
  render({}, 'space')
  // The palette's hint says it reaches hidden panels, in a tooltip rather than inline.
  expect(hint('commandPalette').hasAttribute('data-hint')).toBe(true)
})

test('remapped keys show as remapped, and an action without keys is left out', () => {
  render()
  act(() => setBinding('commandPalette', 'Mod+Shift+P'))
  expect(hints()[0]).toBe(`${formatBinding('Mod+Shift+P')} Commands`)
  act(() => setBinding('search', null))
  expect(hints().some((h) => h.endsWith('Search chats'))).toBe(false)
})

test('extension panels with keys of their own stay out, so the row keeps its four hints on one line', () => {
  render()
  act(() => registerShortcut({ id: 'extension:notes/notes', label: 'Open Notes', defaultKeys: 'Mod+Shift+N' }))
  act(() => registerShortcut({ id: 'extension:artifacts/artifacts', label: 'Open Artifacts', defaultKeys: 'Mod+Shift+A' }))
  expect(hints()).toHaveLength(4)
  expect(hints().some((h) => h.endsWith('Notes') || h.endsWith('Artifacts'))).toBe(false)
  expect(hints().at(-1)).toBe(`${formatBinding('Mod+/')} All shortcuts`)
})

test('clicking a hint does what its keys do', () => {
  const ran: string[] = []
  render({ commandPalette: () => ran.push('palette'), newSpace: () => ran.push('new') })
  act(() => hint('commandPalette').click())
  act(() => hint('newSpace').click())
  expect(ran).toEqual(['palette', 'new'])
})
