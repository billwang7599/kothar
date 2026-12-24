// A name never carries the invisible controls that change which way text reads (U+202E and the like), so a space
// typed as "evil" can't show as "live" in the sidebar, the header or a toast.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { withoutBidiControls } from './shared.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const start = (garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-names-')))) => {
  if (!dirs.includes(garage)) dirs.push(garage)
  const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cores.push(core)
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  return { core, garage }
}
const nameOf = (core: Core, id: string) => core.chats().find((c) => c.id === id)?.name

const CONTROLS = ['\u202E', '\u202A', '\u202B', '\u202C', '\u202D', '\u2066', '\u2067', '\u2068', '\u2069', '\u200E', '\u200F', '\u061C']

describe('names without text-direction controls', () => {
  it('takes out every bidi control and nothing else', () => {
    for (const control of CONTROLS) expect(withoutBidiControls(`a${control}b`)).toBe('ab')
    // Letters of right-to-left scripts, joiners and emoji are text, and stay.
    expect(withoutBidiControls('שלום مرحبا 👩‍💻 名前')).toBe('שלום مرحبا 👩‍💻 名前')
  })

  it('a new space and a rename save the name as typed, reading the right way', () => {
    const { core } = start()
    core.handle({ type: 'chat.create', name: '<b>bold</b> & \u202Eevil' }, () => {})
    const id = core.chats().at(-1)!.id
    expect(nameOf(core, id)).toBe('<b>bold</b> & evil')

    core.handle({ type: 'chat.rename', chatId: id, name: '\u2067Notes\u2069 \u200Fv2' }, () => {})
    expect(nameOf(core, id)).toBe('Notes v2')
  })

  it('a name made only of controls is no name, so the space keeps the one it had', () => {
    const { core } = start()
    core.handle({ type: 'chat.create', name: 'Alpha' }, () => {})
    const id = core.chats().at(-1)!.id
    expect(() => core.handle({ type: 'chat.rename', chatId: id, name: '\u202E \u2066' }, () => {})).toThrow('A chat needs a name')
    expect(nameOf(core, id)).toBe('Alpha')
  })

  it('a name saved with a control before this shows the right way when Kothar opens', () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-names-')))
    const dir = join(garage, 'chats', 'aaaa0001')
    mkdirSync(dir, { recursive: true })
    const info = { id: 'aaaa0001', name: '\u202Eevil', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00.000Z' }
    writeFileSync(join(dir, 'chat.json'), JSON.stringify(info))
    writeFileSync(join(dir, 'log.jsonl'), '')
    const { core } = start(garage)
    expect(nameOf(core, 'aaaa0001')).toBe('evil')
  })
})
