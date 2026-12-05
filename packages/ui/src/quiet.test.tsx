// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { quietWhileClosed, sameButDraft, sameChatsButDrafts, useQuiet, useSteady } from './quiet.ts'
import type { ChatView } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const chat = (over: Partial<ChatView> = {}) => ({ id: 'a', name: 'A', status: 'running', draft: '', items: [], ...over }) as unknown as ChatView

test('chats differing only in their streaming reply count as the same; anything else does not', () => {
  const a = chat()
  expect(sameButDraft(a, { ...a, draft: 'more words' })).toBe(true)
  expect(sameButDraft(a, { ...a, status: 'idle' })).toBe(false)
  expect(sameButDraft(a, { ...a, items: [] })).toBe(false)
  expect(sameButDraft(a, { ...a, queue: [] } as ChatView)).toBe(false)
  expect(sameChatsButDrafts([a], [{ ...a, draft: 'x' }])).toBe(true)
  expect(sameChatsButDrafts([a], [a, chat({ id: 'b' })])).toBe(false)
})

test('useQuiet keeps the first object while only drafts change, and takes the new one once more changes', () => {
  const seen: ChatView[] = []
  const Probe = ({ value }: { value: ChatView }) => {
    seen.push(useQuiet(value, sameButDraft))
    return null
  }
  const root = createRoot(document.createElement('div'))
  const first = chat()
  act(() => root.render(<Probe value={first} />))
  act(() => root.render(<Probe value={{ ...first, draft: 'hi' }} />))
  const done = { ...first, draft: 'hi', status: 'idle' } as ChatView
  act(() => root.render(<Probe value={done} />))
  expect(seen[1]).toBe(first)
  expect(seen[2]).toBe(done)
})

test('useSteady hands out the same functions, which run the latest handlers', () => {
  const calls: number[] = []
  let steady: { run: () => void } | undefined
  const Probe = ({ n }: { n: number }) => {
    const got = useSteady({ run: () => calls.push(n) })
    steady ??= got
    expect(got).toBe(steady)
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<Probe n={1} />))
  act(() => root.render(<Probe n={2} />))
  steady!.run()
  expect(calls).toEqual([2])
})

test('a dialog that stays closed does not draw; it draws as it opens, while open and once as it closes', () => {
  let draws = 0
  const Dialog = ({ open }: { open: boolean; tick: number }) => {
    draws++
    return open ? <p>open</p> : null
  }
  const Quiet = quietWhileClosed(Dialog, (p) => p.open)
  const root = createRoot(document.createElement('div'))
  act(() => root.render(<Quiet open={false} tick={0} />))
  act(() => root.render(<Quiet open={false} tick={1} />))
  act(() => root.render(<Quiet open={false} tick={2} />))
  expect(draws).toBe(1)
  act(() => root.render(<Quiet open tick={3} />))
  act(() => root.render(<Quiet open tick={4} />))
  act(() => root.render(<Quiet open={false} tick={5} />))
  act(() => root.render(<Quiet open={false} tick={6} />))
  expect(draws).toBe(4)
})
