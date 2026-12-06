// A built-in engine can go away (Gemini CLI did, replaced by Antigravity CLI). A main folder saved while it was there
// still names it: in settings.json, in accounts/<engine>.json and in a chat's chat.json. The core must open as usual,
// leave those files alone, and move that chat to an engine that runs when it sends.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

let dirs: string[] = []
let cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  cores = []
})

function open(garage: string, adapters: Adapter[]) {
  const core = openCore({ garage, adapters, defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  return { core, handle, replies }
}

const read = (path: string) => readFileSync(path, 'utf8')
const files = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else out[path.slice(dir.length)] = `${statSync(path).mtimeMs} ${read(path)}`
    }
  }
  walk(dir)
  return out
}

describe('an engine that is no longer built in', () => {
  it('opens a main folder that still names it, keeps its saved files, and moves its chats to an engine that runs', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-removed-engine-')))
    dirs.push(garage)
    const fake = createFakeAdapter([], 0)
    const gone: Adapter = { ...fake, id: 'gemini', name: 'Gemini CLI', accounts: { ...fake.accounts!, apiKeys: true } }

    // Saved while Gemini CLI was a built-in engine: on, with an active API key, and a chat that runs on it.
    const before = open(garage, [fake, gone])
    for (const engine of ['fake', 'gemini']) before.handle({ type: 'engine.setEnabled', engine, enabled: true })
    before.handle({ type: 'account.addApiKey', engine: 'gemini', name: 'Work', key: 'AIza-key-1234' })
    before.handle({ type: 'chat.create', name: 'On Gemini', engine: 'gemini' })
    const chat = before.core.chats().find((c) => c.name === 'On Gemini')!
    expect(chat.engine).toBe('gemini')
    await before.core.close(true)
    expect(JSON.parse(read(join(garage, 'settings.json'))).engines.gemini).toBe(true)
    expect(JSON.parse(read(join(garage, 'accounts', 'gemini.json'))).accounts).toHaveLength(1)
    const saved = files(garage)

    // The next version has no Gemini CLI.
    const after = open(garage, [fake])
    expect(after.core.engines().map((e) => e.id)).toEqual(['fake'])
    expect(after.core.accounts().map((a) => a.engine)).toEqual(['fake'])
    expect(after.core.chats().find((c) => c.id === chat.id)).toMatchObject({ name: 'On Gemini', engine: 'gemini', status: 'idle' })
    await after.core.refreshEngines()

    // Sending moves the chat to an engine that can run, as for any engine that's gone or off, and the turn runs.
    after.handle({ type: 'chat.send', chatId: chat.id, text: 'hi' })
    expect(after.core.chats().find((c) => c.id === chat.id)?.engine).toBe('fake')
    await until(() => after.core.chats().find((c) => c.id === chat.id)?.status === 'idle')

    // Nothing saved for Gemini was deleted.
    await after.core.close(true)
    for (const [path, content] of Object.entries(saved)) {
      if (path.includes('gemini')) expect(files(garage)[path]).toBe(content)
    }
    expect(JSON.parse(read(join(garage, 'settings.json'))).engines.gemini).toBe(true)
  })
})
