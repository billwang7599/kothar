// @vitest-environment jsdom
// The Inbox while the sphere's code is on its way, and when it never comes.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, expect, test, vi } from 'vitest'
import { InboxList } from './inbox-list.tsx'
import { LATE_RETRY_MS } from './late.ts'
import type { ChatView } from './state.ts'

vi.mock('./inbox-sphere.tsx', () => {
  throw new Error('gone')
})
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const space = {
  id: 'a', name: 'Garden', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z', status: 'idle',
  items: [], draft: '', queue: [], doneAt: '2026-01-02T00:01:00.000Z', lastTurn: { asked: 'x', answer: 'Done.' },
} satisfies ChatView

test('the list is there at once with the sphere’s room kept; when its code never comes the room goes too', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  document.body.innerHTML = '<div></div>'
  const root = createRoot(document.querySelector('div')!)
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <Tooltip.Provider>
          <InboxList loaded newSpace={() => {}} chats={[space]} extensions={[]} connected send={() => {}} select={() => {}} />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
  const list = document.querySelector<HTMLElement>('[data-inbox]')!
  expect(list.querySelector('[data-inbox-row]')!.textContent).toContain('Garden')
  expect(list.querySelector('[data-inbox-face="small"]')).not.toBeNull()
  await vi.waitFor(async () => {
    await act(() => vi.advanceTimersByTimeAsync(LATE_RETRY_MS))
    expect(list.querySelector('[data-inbox-face]')).toBeNull()
  })
  expect(list.querySelector('[data-inbox-row]')!.textContent).toContain('Garden')
  expect(list.querySelector('[data-inbox-line-of-spaces]')!.textContent).toBe('1 reply')
  // Nothing says it's missing: nobody asked for it.
  expect(document.querySelector('[data-late-failed]')).toBeNull()
  act(() => root.unmount())
})
