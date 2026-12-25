// @vitest-environment jsdom
// Code asked for by a draw React makes in slices (the workspace under the startup intro) arrives partway through it.
import { startTransition } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { late } from './late.ts'

afterEach(() => vi.restoreAllMocks())

test('late code that arrives while a draw is made in slices is drawn, without making the whole draw again', async () => {
  // Every look at the clock is 1 ms later, so React hands back the page's thread every few rows.
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1))
  let arrive!: (word: string) => void
  const code = late(() => new Promise<string>((done) => (arrive = done)))
  const drawn: number[] = []
  let sliced = false
  function Coloured() {
    return <b>{code.use() ?? 'plain'}</b>
  }
  function Row({ n }: { n: number }) {
    // oxlint-disable-next-line react/globals -- counts the draws
    drawn.push(n)
    if (n === 1) arrive('coloured')
    // oxlint-disable-next-line react/globals -- whether it came before the draw was over
    if (code.get()) sliced = true
    return <i>{n}</i>
  }
  const box = document.createElement('div')
  const root = createRoot(box)
  const rows = Array.from({ length: 20 }, (_, i) => i + 1)
  startTransition(() =>
    root.render(
      <>
        <Coloured />
        {rows.map((n) => (
          <Row key={n} n={n} />
        ))}
      </>,
    ),
  )
  await vi.waitFor(() => expect(box.querySelector('b')?.textContent).toBe('coloured'))
  expect(sliced).toBe(true)
  expect(drawn).toEqual(rows)
  flushSync(() => root.unmount())
})
