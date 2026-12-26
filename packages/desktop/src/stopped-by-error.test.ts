import { afterEach, expect, it, vi } from 'vitest'
import { answerInTime, REOPENS_AFTER_MS, REOPENS_IN_MS, reopensByItself, stoppedByError } from './stopped-by-error.ts'

it('says plainly that Kothar stopped, that chats are saved, and why in one line', () => {
  const { message, detail, buttons } = stoppedByError(new TypeError('x is not a function\nmore'))
  expect(message).toBe('Kothar ran into a problem and stopped')
  expect(detail).toBe('Your chats are saved. Anything still running was stopped.\n\nTypeError: x is not a function')
  expect(buttons).toEqual(['Open Again', 'Quit'])
  expect(stoppedByError(new Error('x'), { byItself: true }).detail).toContain('Kothar opens again by itself in a minute.')
})

it('shows no key, and no wall of text', () => {
  expect(stoppedByError(new Error('ws://127.0.0.1/#token-123 failed'), { secrets: ['token-123'] }).detail).not.toContain('token-123')
  expect(stoppedByError(new Error('x'.repeat(5000))).detail.length).toBeLessThan(300)
})

afterEach(() => vi.useRealTimers())

it('opens again by itself only after a long run, and never into a quit or an update', () => {
  const run = { upMs: REOPENS_AFTER_MS, quitting: false, updateReady: false }
  expect(reopensByItself(run)).toBe(true)
  expect(reopensByItself({ ...run, upMs: REOPENS_AFTER_MS - 1 })).toBe(false)
  expect(reopensByItself({ ...run, quitting: true })).toBe(false)
  expect(reopensByItself({ ...run, updateReady: true })).toBe(false)
})

/** The box as Electron shows it: closed by its signal, it answers as Quit does. */
function openBox() {
  let answer!: (again: boolean) => void
  const quit = new AbortController()
  const closed = vi.fn(() => answer(false))
  const again = answerInTime({
    quit: quit.signal,
    ask: (signal) => {
      signal.addEventListener('abort', closed)
      return new Promise((resolve) => (answer = resolve))
    },
  })
  return { again, answer, quit, closed }
}

it('opens again when nobody answers in time, and closes the box', async () => {
  vi.useFakeTimers()
  const { again, closed } = openBox()
  await vi.advanceTimersByTimeAsync(REOPENS_IN_MS - 1)
  expect(closed).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(await again).toBe(true)
  expect(closed).toHaveBeenCalledOnce()
})

it("goes by the user's answer when there is one", async () => {
  vi.useFakeTimers()
  for (const answer of [true, false]) {
    const box = openBox()
    box.answer(answer)
    expect(await box.again).toBe(answer)
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('stays closed when Kothar is told to quit while it asks', async () => {
  vi.useFakeTimers()
  const { again, quit } = openBox()
  quit.abort()
  expect(await again).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('still opens again when the box cannot be shown', async () => {
  vi.useFakeTimers()
  const again = answerInTime({ quit: new AbortController().signal, ask: async () => Promise.reject(new Error('no window')) })
  await vi.advanceTimersByTimeAsync(REOPENS_IN_MS)
  expect(await again).toBe(true)
})
