import { EventEmitter, getEventListeners } from 'node:events'
import type { ServerResponse } from 'node:http'
import type { Extension } from '@kothar/extension-api'
import { expect, it } from 'vitest'
import { openToolSteps } from './activity-steps.ts'
import { sessionCalls } from './tool-calls.ts'

const response = () => Object.assign(new EventEmitter(), { destroyed: false }) as unknown as ServerResponse & EventEmitter
// A call that runs until its signal is aborted, giving back why.
const untilStopped = (signal: AbortSignal) =>
  new Promise<string>((resolve) => {
    if (signal.aborted) resolve(String(signal.reason))
    else signal.addEventListener('abort', () => resolve(String(signal.reason)), { once: true })
  })

it('stops only the call the engine cancelled or hung up on, and every call once the turn stops', async () => {
  const calls = sessionCalls()
  const [one, two, three, four] = [response(), response(), response(), response()]
  const running = [one, two, three, four].map((from, i) => calls.run(i + 1, from, untilStopped))
  const stopped: number[] = []
  running.forEach((call, i) => void call.then(() => stopped.push(i + 1)))
  calls.cancel(1)
  expect(await running[0]).toBe('AbortError: The engine stopped waiting for this call')
  two.emit('close')
  expect(await running[1]).toContain('The engine stopped waiting')
  expect(stopped).toEqual([1, 2])
  calls.stop()
  expect(await Promise.all(running.slice(2))).toEqual(['AbortError: The turn was stopped', 'AbortError: The turn was stopped'])
  // One the engine still makes while it winds down starts stopped.
  expect(await calls.run(5, response(), async (signal) => signal.aborted)).toBe(true)
})

it('guesses at neither of two calls with one id, from two connections of the engine', async () => {
  const calls = sessionCalls()
  const signals: AbortSignal[] = []
  const running = [response(), response()].map((from) => calls.run(1, from, (signal) => (signals.push(signal), untilStopped(signal))))
  calls.cancel(1)
  expect(signals.map((signal) => signal.aborted)).toEqual([false, false])
  calls.stop()
  await Promise.all(running)
})

it('leaves nothing behind after thousands of calls, however they end', async () => {
  const calls = sessionCalls()
  // One connection, as an engine that keeps it open.
  const from = response()
  const signals: AbortSignal[] = []
  for (let i = 0; i < 3000; i++) {
    await calls
      .run(i, from, async (signal) => {
        signals.push(signal)
        if (i % 2) throw new Error('failed')
      })
      .catch(() => {})
  }
  expect(from.listenerCount('close')).toBe(0)
  calls.stop()
  expect(signals.some((signal) => signal.aborted)).toBe(false)
})

it('stops the tools an extension calls once every agent call of its is stopped, and leaves no listener', async () => {
  const steps = openToolSteps({ emit() {} } as never)
  const reader = { id: 'reader', name: 'Reader' } as Extension
  const [a, b] = [new AbortController(), new AbortController()]
  const ends = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const running = [a, b].map((call, i) => steps.run(reader, 'c', 'read', {}, () => ends[i]!.promise, call.signal))
  const step = steps.step(reader, 'c', reader, 'open', {})!
  a.abort()
  expect(step.signal.aborted).toBe(false)
  b.abort()
  expect(step.signal.aborted).toBe(true)
  // A new call while the stopped ones wind down isn't stopped with them.
  const c = new AbortController()
  const end = Promise.withResolvers<void>()
  const next = steps.run(reader, 'c', 'read', {}, () => end.promise, c.signal)
  expect(steps.step(reader, 'c', reader, 'open', {})!.signal.aborted).toBe(false)
  for (const one of [...ends, end]) one.resolve()
  await Promise.all([...running, next])
  expect(getEventListeners(c.signal, 'abort')).toEqual([])
})
