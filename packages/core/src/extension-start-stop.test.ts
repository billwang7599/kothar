import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { fakeMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { openStartStop } from './extension-start-stop.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const extensionOf = (more: Partial<Extension>): Extension => ({ id: 'one', name: 'One', description: '', enabledByDefault: true, ...more })

// One extension over fakes; heard: everything that happened, in order.
function open(more: (heard: string[]) => Partial<Extension>) {
  const heard: string[] = []
  const errors: unknown[] = []
  const extension = extensionOf(more(heard))
  const state = { on: true, ready: true }
  const startStop = openStartStop({
    garage: '/nowhere',
    extensions: [extension],
    community: new Set(),
    ready: () => state.ready,
    isOn: () => state.on,
    contextOf: () => ({ values: {}, host: {} as never }),
    extensionError: (_extension, error) => errors.push(error),
    upgradesStarted: () => heard.push('upgrades'),
    dropProvided: () => heard.push('dropped'),
    stopSpawned: () => heard.push('programs stopped'),
  })
  return { extension, heard, errors, state, ...startStop }
}

it('calls onStop of an extension without an onStart, and of one whose onStart ran, but not of one whose never did', async () => {
  const none = open((heard) => ({ onStop: () => void heard.push('stop') }))
  expect(await none.stop(none.extension)).toBe(true)
  expect(none.heard).toEqual(['stop', 'dropped', 'programs stopped'])

  const both = open((heard) => ({ onStart: () => void heard.push('start'), onStop: () => void heard.push('stop') }))
  await both.stop(both.extension)
  expect(both.heard).toEqual(['dropped', 'programs stopped'])
  both.start(both.extension)
  await both.stop(both.extension)
  expect(both.heard.slice(2)).toEqual(['upgrades', 'start', 'stop', 'dropped', 'programs stopped'])
})

it('stops its programs only once an async onStop has ended, and starts it again only after that', async () => {
  let end = () => {}
  const t = open((heard) => ({
    onStart: () => void heard.push('start'),
    onStop: () => new Promise<void>((resolve) => (end = resolve)).then(() => void heard.push('stopped')),
  }))
  t.start(t.extension)
  t.heard.length = 0
  const stopped = t.stop(t.extension)
  // On again before it's done.
  t.start(t.extension)
  await Promise.resolve()
  expect(t.heard).toEqual(['dropped'])
  end()
  expect(await stopped).toBe(true)
  await vi.waitFor(() => expect(t.heard).toEqual(['dropped', 'stopped', 'programs stopped', 'start']))
})

it("says it didn't stop cleanly when onStop throws, rejects or takes over five seconds, and goes on all the same", async () => {
  for (const onStop of [() => { throw new Error('boom') }, () => Promise.reject(new Error('boom'))]) {
    const t = open(() => ({ onStop }))
    expect(await t.stop(t.extension)).toBe(false)
    expect(t.errors).toEqual([new Error('boom')])
    expect(t.heard).toContain('programs stopped')
  }
  vi.useFakeTimers()
  const slow = open(() => ({ onStop: () => new Promise<void>(() => {}) }))
  const stopped = slow.stop(slow.extension)
  await vi.advanceTimersByTimeAsync(4999)
  expect(slow.heard).toEqual(['dropped'])
  await vi.advanceTimersByTimeAsync(1)
  expect(await stopped).toBe(false)
  expect(slow.heard).toEqual(['dropped', 'programs stopped'])
})

it('is waited for as Kothar quits, before the last saves, also without an onStart', async () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-stop-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  let end = () => {}
  const heard: string[] = []
  const watcher = extensionOf({
    onStop: () => {
      heard.push('stopping')
      return new Promise<void>((resolve) => (end = resolve)).then(() => void heard.push('stopped'))
    },
  })
  const off = extensionOf({ id: 'off', enabledByDefault: false, onStop: () => void heard.push('never on') })
  const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: fakeMachine().machine, extensions: [watcher, off] })
  const closed = core.close(true).then(() => heard.push('closed'))
  await vi.waitFor(() => expect(heard).toEqual(['stopping']))
  end()
  await closed
  expect(heard).toEqual(['stopping', 'stopped', 'closed'])
})
