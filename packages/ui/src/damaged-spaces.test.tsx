// @vitest-environment jsdom
// A space whose saved files couldn't be read at start stays in the sidebar as a quiet "Couldn't open" row, with what
// the user can do from it, instead of vanishing behind a toast the startup intro covers.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, DamagedSpace } from '@kothar/core/shared'
import { ChatNav } from './sidebar.tsx'
import { receiveDamagedSpaces, resetDamagedSpaces } from './damaged-spaces-store.ts'
import type { ChatView } from './state.ts'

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
  resetDamagedSpaces()
})

const SPACE: ChatView = {
  id: 's1',
  name: 'Kothar',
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
const ALPHA: DamagedSpace = { id: 'a1', name: 'Alpha', dir: '/garage/chats/a1', reason: '/garage/chats/a1/chat.json is damaged (Unexpected end of JSON input)' }

function render(sent: ClientMessage[], connected = true) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <ChatNav chats={[SPACE]} selectedId="s1" connected={connected} send={(m) => sent.push(m)} select={() => {}} askName={() => {}} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const row = () => container.querySelector<HTMLButtonElement>('[data-damaged-space="a1"]')
const snapshot = (damaged?: DamagedSpace[]) =>
  receiveDamagedSpaces({ type: 'snapshot', ...(damaged && { damaged }) } as Parameters<typeof receiveDamagedSpaces>[0])

test('no damaged space, no row', () => {
  render([])
  snapshot()
  expect(container.querySelector('[data-damaged-spaces]')).toBeNull()
})

test('a damaged space shows under the spaces by name, muted, saying it couldn’t open, with what went wrong for screen readers', () => {
  render([])
  act(() => snapshot([ALPHA]))
  expect(row()?.textContent).toBe('AlphaCouldn’t open')
  expect(row()?.getAttribute('aria-description')).toBe(ALPHA.reason)
  expect(row()?.className).toContain('text-muted')
  // Not amber or red: nothing waits on the user, and nothing was lost.
  expect(row()?.className).not.toMatch(/amber|red|danger/)
})

test('its menu tries again or shows its folder; once it opens the row goes', async () => {
  const sent: ClientMessage[] = []
  render(sent)
  act(() => snapshot([ALPHA]))
  const pick = async (label: RegExp) => {
    act(() => {
      row()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    })
    await vi.waitFor(() => expect(document.querySelector('[data-menu]')).not.toBeNull())
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => label.test(el.textContent ?? ''))!
    act(() => item.click())
  }
  await pick(/Try again/)
  expect(sent).toContainEqual({ type: 'chat.reopen', chatId: 'a1' })
  await pick(/Show in (Finder|folder)/)
  expect(sent).toContainEqual({ type: 'reveal', path: '/garage/chats/a1' })

  act(() => receiveDamagedSpaces({ type: 'spaces.damaged', spaces: [] }))
  expect(row()).toBeNull()
})
