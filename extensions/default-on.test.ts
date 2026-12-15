import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createMemoryExtension } from './memory/index.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

// A core on the fake engine with Memory, the built-in with a switch, and one more on by default, on a garage whose
// settings.json holds saved.
async function start(saved?: object) {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-default-on-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  if (saved) writeFileSync(join(garage, 'settings.json'), JSON.stringify(saved))
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, adapters: [createFakeAdapter()], extensions: [createMemoryExtension(), { id: 'untouched', name: 'Untouched', description: '', enabledByDefault: true }], machine: sandboxingMachine })
  cleanups.push(() => kothar.close(true))
  const on = Object.fromEntries(kothar.core.extensions().map((e) => [e.id, e.enabled]))
  const settings = () => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')) as { extensions?: object }
  return { on, settings }
}

it('turns Memory on for a fresh install', async () => {
  const { on } = await start()
  expect(on).toEqual({ memory: true, untouched: true })
})

it('keeps a switch the user saved, on or off, and gives the new default to the ones they never touched', async () => {
  const saved = { extensions: { memory: { enabled: false, mode: 'tree' } } }
  const { on, settings } = await start(saved)
  expect(on).toEqual({ memory: false, untouched: true })
  expect(settings().extensions).toMatchObject(saved.extensions)
})
