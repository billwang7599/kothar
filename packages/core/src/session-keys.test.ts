import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { realPath, sandboxed } from './machine.ts'
import { KEY_FILE, SESSION_KEYS_DIR } from './session-keys.ts'
import type { Adapter, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function start(before?: (garage: string) => void) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-session-keys-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  before?.(garage)
  const sessions: SessionOptions[] = []
  // What the session's key folder held while it ran, read as it started.
  const held: { token?: string; mode?: number }[] = []
  const fake = createFakeAdapter([{ type: 'text.completed', text: 'ok' }], 0)
  const adapter: Adapter = {
    ...fake,
    kotharMcp: true,
    start(machine, options, emit) {
      sessions.push(options)
      const dir = options.kotharMcp?.dir
      held.push(dir ? { token: readFileSync(join(dir, KEY_FILE), 'utf8'), mode: statSync(dir).mode & 0o777 } : {})
      return fake.start(machine, options, emit)
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine })
  cleanups.push(() => core.close(true))
  core.serveMcp('http://127.0.0.1:1/mcp')
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  core.handle({ type: 'chat.create', name: 'Space' }, () => {})
  const id = core.chats()[0]!.id
  const turn = async () => {
    const count = sessions.length
    core.handle({ type: 'chat.send', chatId: id, text: 'go' }, () => {})
    await until(() => sessions.length > count && core.chats().find((c) => c.id === id)?.status === 'idle')
    return { options: sessions.at(-1)!, held: held.at(-1)! }
  }
  return { garage, core, id, turn }
}

describe("each session's key for Kothar's tools", () => {
  it('sits in a folder of its own, which only its sandbox gets back, and goes when the session does', async () => {
    const t = start()
    const { options, held } = await t.turn()
    const { token, dir } = options.kotharMcp!
    expect(dir).toBeDefined()
    expect(dirname(dir!)).toBe(join(t.garage, SESSION_KEYS_DIR))
    expect(held).toEqual({ token, mode: 0o700 })
    expect(options.sandbox?.own).toBe(dir)
    expect(existsSync(dir!)).toBe(false)
    // A new folder each session, under a new token.
    const next = (await t.turn()).options.kotharMcp!
    expect(next.dir).not.toBe(dir)
    expect(next.token).not.toBe(token)
  })

  it('is kept from every sandbox while the core runs, and no longer once it closes', async () => {
    const t = start()
    const root = realPath(join(t.garage, SESSION_KEYS_DIR))
    const kept = () => sandboxed('/bin/echo', [], { writable: [] }, 'darwin').args.some((a) => /^H\d+=/.test(a) && a.endsWith(`=${root}`))
    expect(kept()).toBe(true)
    await t.core.close(true)
    expect(kept()).toBe(false)
    // Emptied, not deleted: a sandbox left running would see a folder made anew (session-keys.ts).
    expect(readdirSync(root)).toEqual([])
  })

  it('closes when the main folder is gone already', async () => {
    const t = start()
    rmSync(t.garage, { recursive: true })
    await expect(t.core.close(true)).resolves.not.toThrow()
  })

  it('is given to a session on Allow all too, with no sandbox, so its key is no easier to take', async () => {
    const t = start()
    t.core.handle({ type: 'chat.setPermission', chatId: t.id, name: 'editAnywhere', enabled: true }, () => {})
    const { options, held } = await t.turn()
    expect(options.sandbox).toBeUndefined()
    expect(held.token).toBe(options.kotharMcp!.token)
  })

  it('starts clean: folders a core that stopped without cleaning up left are removed', () => {
    const t = start((garage) => {
      mkdirSync(join(garage, SESSION_KEYS_DIR, 'old'), { recursive: true })
      writeFileSync(join(garage, SESSION_KEYS_DIR, 'old', KEY_FILE), 'dead')
    })
    expect(existsSync(join(t.garage, SESSION_KEYS_DIR, 'old'))).toBe(false)
  })
})
