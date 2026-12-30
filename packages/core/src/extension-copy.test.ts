// What one loaded copy of a community extension may still do, and what it's in the middle of (extension-copy.ts).
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { copyOf, hostOfCopy, ofCopy, onQuiet, ReplacedCopyError, setReplaced, usesOfCopy, workOf } from './extension-copy.ts'

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))

const extensionWith = (more: object): Extension => copyOf({ id: 'one', name: 'One', description: '', enabledByDefault: false, ...more } as Extension, ['tools'])
const call = (fn: unknown, ...args: unknown[]) => (fn as (...args: unknown[]) => unknown)(...args)
const later = <T = void>() => Promise.withResolvers<T>()

describe('what it has going', () => {
  it('counts its tools, download, upgrades and other hooks until each has ended, whatever way it does', async () => {
    const work = later<string>()
    // A function of its own each, as an extension's are.
    const slow = () => () => work.promise
    const extension = extensionWith({
      tools: [{ name: 'find', run: slow() }],
      setup: { check: slow(), install: slow() },
      upgrades: [{ version: 1, run: slow() }],
      onTurnCompleted: slow(),
    })
    const quiet = vi.fn()
    const stop = onQuiet(extension, quiet)
    const results = [call(extension.tools![0]!.run), call(extension.setup!.install), call(extension.upgrades![0]!.run), call(extension.onTurnCompleted), call(extension.setup!.check)]
    expect(workOf(extension).map(({ kind }) => kind)).toEqual(['tool', 'download', 'upgrade', 'other', 'other'])
    work.reject(new Error('boom'))
    const ended = await Promise.allSettled(results)
    expect(ended.every((result) => result.status === 'rejected' && (result.reason as Error).message === 'boom')).toBe(true)
    expect(workOf(extension)).toEqual([])
    expect(quiet).toHaveBeenCalledTimes(1)
    stop()
  })

  it('leaves out onStart, which may go on for as long as it runs, and hooks that end at once', () => {
    const extension = extensionWith({ onStart: () => new Promise(() => {}), onStop: () => new Promise(() => {}), onTurnCompleted: () => 'done' })
    void call(extension.onStart)
    void call(extension.onStop)
    expect(call(extension.onTurnCompleted)).toBe('done')
    expect(workOf(extension)).toEqual([])
  })

  it('counts what it asks of Kothar, a question by its chat, but not waiting to be online', async () => {
    const extension = extensionWith({})
    const answer = later()
    const host = hostOfCopy(extension, { askUser: () => answer.promise, complete: () => answer.promise, whenOnline: () => new Promise(() => {}) } as unknown as ExtensionHost)
    void host.whenOnline()
    const asked = [host.askUser!('c1', []), host.complete({} as never)]
    expect(workOf(extension)).toEqual([{ kind: 'answer', chatId: 'c1' }, { kind: 'other' }])
    answer.resolve()
    await Promise.all(asked)
    expect(workOf(extension)).toEqual([])
  })
})

describe('the same extension', () => {
  it('keeps its own object as this, stays live, and gives the same parts each time', () => {
    class Counter {
      id = 'one'
      name = 'One'
      #count = 0
      tools: { name: string; run(): number }[] = [Object.freeze({ name: 'up', run: () => this.up() })]
      up() {
        return ++this.#count
      }
      get times() {
        return this.#count
      }
    }
    const exported = new Counter()
    const extension = copyOf(exported as unknown as Extension, []) as unknown as Counter
    expect(extension.up()).toBe(1)
    expect(extension.tools[0]!.run()).toBe(2)
    expect(extension.times).toBe(2)
    expect(extension.tools.find((tool) => tool.name === 'up')).toBe(extension.tools[0])
    exported.tools.push({ name: 'more', run: () => 7 })
    expect(extension.tools.map((tool) => tool.name)).toEqual(['up', 'more'])
    expect(JSON.stringify(extension)).toBe(JSON.stringify(exported))
    expect(usesOfCopy(extension as unknown as Extension)).toEqual([])
  })
})

describe('once replaced', () => {
  it('is refused by all it kept of Kothar, says so once in the log, and works again if it is brought back', async () => {
    const extension = extensionWith({})
    const storage = () => ({ dir: '/x', write: vi.fn() })
    const other = { open: vi.fn(() => 'opened') }
    const kothar = { note: vi.fn(), storage: storage(), chatStorage: storage, everyChatStorage: () => [{ chatId: 'c1', storage: storage() }], use: () => other }
    const host = hostOfCopy(extension, kothar as unknown as ExtensionHost)
    const kept = [
      () => host.note('c1', 'hi'),
      () => host.storage.write('a', 'b'),
      ...[host.chatStorage('c1'), host.everyChatStorage()[0]!.storage].map((files) => () => files.write('a', 'b')),
      ...[host.use<typeof other>('other')!].map((api) => () => api.open()),
    ]
    expect(host.use('other')).toBe(host.use('other'))
    for (const run of kept) expect(run).not.toThrow()
    setReplaced(extension, true)
    for (const run of kept) expect(run).toThrow(ReplacedCopyError)
    expect(kothar.note).toHaveBeenCalledTimes(1)
    expect(other.open).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenCalledTimes(1)
    setReplaced(extension, false)
    for (const run of kept) expect(run).not.toThrow()
  })

  it('no longer answers through what it shared, a class of its own too', async () => {
    const extension = extensionWith({})
    class Api {
      #text = 'kept'
      read() {
        return Promise.resolve(this.#text)
      }
    }
    const api = ofCopy(extension, new Api(), 'other')
    const reading = api.read()
    expect(workOf(extension)).toHaveLength(1)
    expect(await reading).toBe('kept')
    setReplaced(extension, true)
    expect(() => api.read()).toThrow(ReplacedCopyError)
  })
})
