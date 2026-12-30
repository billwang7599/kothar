// @vitest-environment jsdom
// A space's empty chat names one key, the palette's, which reaches everything else: read from the live keymap, so a
// remapped key shows as remapped and an unbound one goes. A click does what the key does.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { EmptyChat } from './chat/empty-chat.tsx'
import { formatBinding, reloadShortcuts, setBinding, useShortcuts, type ShortcutHandlers } from './shortcuts.ts'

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

function render(handlers: ShortcutHandlers = {}, home = false) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <Keys handlers={handlers} />
            <EmptyChat chatId="c1" name="Site" home={home} connected />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const hints = () =>
  [...host.querySelectorAll('[data-key-hint]')].map((li) => `${li.querySelector('kbd')!.textContent} ${li.querySelector('span')!.textContent}`)
const hint = (id: string) => host.querySelector<HTMLButtonElement>(`[data-key-hint="${id}"] button`)!

test("a space's empty chat shows the palette's key and nothing more; Home shows none", () => {
  render()
  expect(hints()).toEqual([`${formatBinding('Mod+P')} Commands`])
  // What it reaches is in a tooltip, not inline.
  expect(hint('commandPalette').hasAttribute('data-hint')).toBe(true)
  render({}, true)
  expect(hints()).toEqual([])
})

test('a remapped key shows as remapped, and without a key there is no hint', () => {
  render()
  act(() => setBinding('commandPalette', 'Mod+Shift+P'))
  expect(hints()).toEqual([`${formatBinding('Mod+Shift+P')} Commands`])
  act(() => setBinding('commandPalette', null))
  expect(hints()).toEqual([])
})

test('clicking the hint does what its key does', () => {
  const ran: string[] = []
  render({ commandPalette: () => ran.push('palette') })
  act(() => hint('commandPalette').click())
  expect(ran).toEqual(['palette'])
})
