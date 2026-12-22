import { expect, it, vi } from 'vitest'
import { until, WAIT_MS } from './test-wait.ts'

it('resolves once the check holds, sync or async', async () => {
  let calls = 0
  await until(() => ++calls === 3)
  expect(calls).toBe(3)
  let asyncCalls = 0
  await until(async () => ++asyncCalls === 2, { everyMs: 1 })
  expect(asyncCalls).toBe(2)
})

it('says what it waited for and for how long when it gives up', async () => {
  await expect(until(() => false, { tries: 3, everyMs: 1, what: 'the reply' })).rejects.toThrow(
    'Timed out after 3 checks 1 ms apart waiting for the reply',
  )
  await expect(until(() => false, { timeoutMs: 20, everyMs: 5 })).rejects.toThrow('Timed out after 20 ms')
})

it('gives up by the clock by default, not after a number of checks, so a busy machine gets the same time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  try {
    let checks = 0
    const waited = until(() => ++checks < 0).then(
      () => 'held',
      (error: Error) => error.message,
    )
    // The old budget (400 checks 5 ms apart) would have given up at about 2 s.
    await vi.advanceTimersByTimeAsync(WAIT_MS / 2)
    expect(checks).toBeGreaterThan(400)
    await vi.advanceTimersByTimeAsync(WAIT_MS / 2 + 10)
    expect(await waited).toBe(`Timed out after ${WAIT_MS} ms`)
  } finally {
    vi.useRealTimers()
  }
})
