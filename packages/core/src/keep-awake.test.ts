import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FAKE_DEFAULTS, FAKE_MODELS } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { openKeepAwake } from './keep-awake.ts'
import { SUMMARY_MODELS } from './models.ts'
import type { Adapter, EngineEvent } from './shared.ts'
import { until } from './test-wait.ts'

// A hold that records each start and stop, so a test sees exactly when the computer is kept awake.
function recordingHold() {
  const log: string[] = []
  let holds = 0
  return {
    log,
    hold: () => {
      const id = ++holds
      log.push(`start ${id}`)
      return () => void log.push(`stop ${id}`)
    },
    held: () => log.filter((l) => l.startsWith('start')).length > log.filter((l) => l.startsWith('stop')).length,
  }
}

describe('openKeepAwake', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('holds once for overlapping work and lets go a grace period after the last ends', () => {
    const h = recordingHold()
    const awake = openKeepAwake(h.hold, 1000)
    awake.set('chat:a', true)
    awake.set('chat:b', true)
    awake.set('chat:a', true)
    awake.set('chat:a', false)
    vi.advanceTimersByTime(5000)
    expect(h.log).toEqual(['start 1'])
    awake.set('chat:b', false)
    vi.advanceTimersByTime(999)
    expect(h.held()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(h.log).toEqual(['start 1', 'stop 1'])
  })

  it('keeps the same hold when new work starts within the grace period', () => {
    const h = recordingHold()
    const awake = openKeepAwake(h.hold, 1000)
    awake.set('chat:a', true)
    awake.set('chat:a', false)
    vi.advanceTimersByTime(500)
    awake.set('chat:b', true)
    vi.advanceTimersByTime(5000)
    expect(h.log).toEqual(['start 1'])
    awake.set('chat:b', false)
    vi.advanceTimersByTime(1000)
    awake.set('chat:c', true)
    expect(h.log).toEqual(['start 1', 'stop 1', 'start 2'])
  })

  it('ignores ending work that never started, and lets go at once on close', () => {
    const h = recordingHold()
    const awake = openKeepAwake(h.hold, 1000)
    awake.set('chat:a', false)
    expect(h.log).toEqual([])
    awake.set('chat:a', true)
    awake.close()
    expect(h.log).toEqual(['start 1', 'stop 1'])
    awake.set('chat:b', true)
    vi.advanceTimersByTime(5000)
    expect(h.log).toEqual(['start 1', 'stop 1'])
  })

  it('holds during a call whether it resolves or throws', async () => {
    const h = recordingHold()
    const awake = openKeepAwake(h.hold, 0)
    let finish!: () => void
    const call = awake.during(() => new Promise<void>((resolve) => (finish = resolve)))
    const failing = awake.during(() => Promise.reject(new Error('timed out'))).catch(() => undefined)
    await failing
    expect(h.held()).toBe(true)
    finish()
    await call
    vi.advanceTimersByTime(0)
    expect(h.log).toEqual(['start 1', 'stop 1'])
  })

  it('does nothing without a hold, and survives one that throws', () => {
    openKeepAwake(undefined).set('chat:a', true)
    const awake = openKeepAwake(() => {
      throw new Error('no blocker')
    }, 0)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => awake.set('chat:a', true)).not.toThrow()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('keeping the computer awake in the core', () => {
  const dirs: string[] = []
  const cores: Core[] = []
  afterEach(async () => {
    await Promise.all(cores.splice(0).map((core) => core.close(true)))
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  // An engine whose turn runs until the test ends it, and whose one-shot call returns when the test says.
  function setup() {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-awake-')))
    dirs.push(garage)
    let emitTurn: ((event: EngineEvent) => void) | undefined
    let answer: ((text: string) => void) | undefined
    const adapter: Adapter = {
      id: 'stub',
      detect: async () => ({ installed: true, signedIn: true, ...FAKE_DEFAULTS, models: [...FAKE_MODELS, SUMMARY_MODELS[0]!] }),
      start: (_machine, _options, emit) => ({
        prompt() {
          emitTurn = emit
          emit({ type: 'turn.started' })
        },
        interrupt() {},
        respond() {},
        close() {},
      }),
      complete: () => new Promise<string>((resolve) => (answer = resolve)),
    }
    let host: ExtensionHost | undefined
    const extension: Extension = {
      id: 'main-extension',
      name: 'Main',
      description: '',
      enabledByDefault: true,
      chats: [{ id: 'main', name: 'Main', instructions: '', seesAll: true }],
      onStart: ({ host: given }) => void (host = given),
    }
    const h = recordingHold()
    const core = openCore({
      garage,
      adapters: [adapter],
      defaultEngine: 'stub',
      machine: sandboxingMachine,
      extensions: [extension],
      keepAwake: h.hold,
      keepAwakeGraceMs: 0,
    })
    cores.push(core)
    core.handle({ type: 'engine.setEnabled', engine: 'stub', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    const status = () => core.chats().find((c) => c.id === 'main')?.status
    return {
      core,
      h,
      status,
      host: () => host!,
      send: (text: string) => core.handle({ type: 'chat.send', chatId: 'main', text }, () => {}),
      endTurn: () => emitTurn!({ type: 'turn.completed' }),
      answer: (text: string) => answer!(text),
      answered: () => answer !== undefined,
    }
  }

  it('holds while a reply runs and lets go once it ends', async () => {
    const t = setup()
    await t.core.refreshEngines()
    expect(t.h.log).toEqual([])
    t.send('hi')
    await until(() => t.status() === 'running')
    expect(t.h.held()).toBe(true)
    t.endTurn()
    await until(() => t.status() === 'idle')
    await until(() => !t.h.held())
    expect(t.h.log).toEqual(['start 1', 'stop 1'])
  })

  it('holds while a memory summary call is out', async () => {
    const t = setup()
    await t.core.refreshEngines()
    await until(() => t.host() !== undefined)
    const call = t.host().complete({ system: 'S', prompt: 'P', timeoutMs: 10_000 })
    await until(t.answered)
    expect(t.h.held()).toBe(true)
    t.answer('DONE')
    expect(await call).toBe('DONE')
    await until(() => !t.h.held())
    expect(t.h.log).toEqual(['start 1', 'stop 1'])
  })

  it('lets go when the core closes mid-reply', async () => {
    const t = setup()
    await t.core.refreshEngines()
    t.send('hi')
    await until(() => t.status() === 'running')
    expect(t.h.held()).toBe(true)
    await t.core.close(true)
    expect(t.h.held()).toBe(false)
  })
})
