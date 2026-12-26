import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionHost } from '@kothar/extension-api'
import { until as waitUntil } from '@kothar/core/test-wait'
import { startDirect } from './direct.ts'
import { createBrowserExtension } from './index.ts'
import { frame } from './native.ts'
import { type RelayOptions, startRelay } from './relay.ts'
import { readSaved, save, writeWhole } from './saved.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-saved-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const until = (check: () => boolean) => waitUntil(check, { tries: 300, everyMs: 10 })
const TOKEN = 'kept-token-kept-token-kept'
// As a crash midway through a save leaves it.
const TORN = `{"port":41000,"token":"${TOKEN.slice(0, 9)}`
const damagedIn = (dir: string) => readdirSync(dir).filter((name) => name.includes('.damaged-'))

const relayAt = async (stateFile: string, more: Partial<RelayOptions> = {}) => {
  const relay = await startRelay({ stateFile, port: 0, ...more })
  cleanups.push(() => relay.close())
  return relay
}
// Browser on a host with this folder, by the extension's route unless its files say otherwise.
const browserIn = async (dir: string) => {
  const notified: string[] = []
  const host = { storage: { dir }, space: () => undefined, refresh: () => {}, notify: ({ title }: { title: string }) => void notified.push(title) } as unknown as ExtensionHost
  const { extension } = createBrowserExtension({ relay: { port: 0 }, direct: { installs: [], open: () => {} }, relayRetryMs: 10 })
  const context = { values: {}, host }
  await extension.onStart!(context)
  cleanups.push(() => extension.onStop!(context))
  return { extension, context, notified, view: () => JSON.stringify(extension.settingsView!.render(context)) }
}

it('writes a file whole or not at all, for the user only', () => {
  const file = join(tempDir(), 'deep', 'a.json')
  writeWhole(file, '{"a":1}')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  // The place is taken by a folder with something in it: the move fails, and nothing is left behind.
  const taken = join(tempDir(), 'b.json')
  mkdirSync(join(taken, 'x'), { recursive: true })
  expect(() => writeWhole(taken, 'new')).toThrow()
  expect(readdirSync(join(taken, '..'))).toEqual(['b.json'])
})

it('moves a damaged file aside before saving, and never touches one it cannot read', () => {
  const dir = tempDir()
  const file = join(dir, 'a.json')
  const whole = ({ a }: Record<string, unknown>) => typeof a === 'number'
  for (const text of ['', '{"a":', '[1]', 'null', '{"a":"1"}']) {
    writeFileSync(file, text)
    expect(readSaved(file, whole), text).toEqual({ is: 'damaged' })
    save(file, { a: 2 }, whole)
    expect(readSaved(file, whole)).toEqual({ is: 'read', value: { a: 2 } })
  }
  expect(damagedIn(dir)).toHaveLength(5)
  expect(damagedIn(dir).map((name) => readFileSync(join(dir, name), 'utf8'))).toContain('{"a":"1"}')
  // A folder in its place reads as one that can't be read, whoever runs the test.
  const unreadable = join(dir, 'b.json')
  mkdirSync(unreadable)
  expect(readSaved(unreadable, whole)).toEqual({ is: 'unreadable' })
  expect(() => save(unreadable, { a: 1 }, whole)).toThrow("can't read")
  expect(statSync(unreadable).isDirectory()).toBe(true)
})

it('a damaged pairing file costs nothing when the code Chrome was given is there', async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'relay.json')
  writeFileSync(stateFile, TORN)
  let lost = 0
  const relay = await relayAt(stateFile, { otherCopy: () => `KOTHAR:41000:${TOKEN}`, onLost: () => lost++ })
  // The same token, so the Chrome that holds it connects as before.
  expect(relay.code.endsWith(`:${TOKEN}`)).toBe(true)
  expect(relay.state).toBe('closed')
  expect(lost).toBe(0)
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ token: TOKEN, paired: true, everPaired: true })
  expect(damagedIn(dir)).toHaveLength(1)
})

it('a damaged pairing file with no other copy is kept aside, and the user hears there is a new code', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'chrome-extension.json'), TORN)
  const { notified, view } = await browserIn(dir)
  expect(notified).toEqual(['Connect Chrome to Kothar again'])
  expect(view()).toMatch(/KOTHAR:\d+:/)
  expect(damagedIn(dir).map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual([TORN])
})

it("a pairing file that can't be read just now is left alone and tried again, and Chrome is never turned away", async () => {
  const dir = tempDir()
  const file = join(dir, 'chrome-extension.json')
  mkdirSync(file)
  const { notified, view } = await browserIn(dir)
  expect(view()).toContain('Starting…')
  expect(view()).not.toContain('KOTHAR:')
  expect(notified).toEqual([])
  expect(statSync(file).isDirectory()).toBe(true)
  // It can be again.
  rmSync(file, { recursive: true })
  writeFileSync(file, JSON.stringify({ port: 0, token: TOKEN, paired: true, everPaired: true }))
  await until(() => view().includes(`:${TOKEN}`))
  expect(view()).toContain('Chrome isn’t connected now')
})

it("a new code that can't be saved isn't made", async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'relay.json')
  const relay = await relayAt(stateFile)
  const { code } = relay
  rmSync(stateFile)
  mkdirSync(stateFile)
  expect(() => relay.repair()).toThrow("can't read")
  expect(relay.code).toBe(code)
})

it('a damaged file never moves the user to the other way to Chrome', async () => {
  const dir = tempDir()
  // Paired through the extension, after connecting straight once; the route was never picked.
  writeFileSync(join(dir, 'chrome-extension.json'), '')
  writeFileSync(join(dir, 'chrome-direct.json'), JSON.stringify({ everConnected: true }))
  mkdirSync(join(dir, 'native-host'))
  writeFileSync(join(dir, 'native-host', 'pairing.msg'), frame({ code: `KOTHAR:41000:${TOKEN}` }))
  const { view, notified } = await browserIn(dir)
  expect(view()).toContain(`:${TOKEN}`)
  expect(notified).toEqual([])
})

it('straight to Chrome, a damaged file still says Chrome connected before, and one that cannot be read is left alone', async () => {
  const dir = tempDir()
  const stateFile = join(dir, 'chrome-direct.json')
  writeFileSync(stateFile, '{"everConnected":tr')
  const direct = await startDirect({ stateFile, installs: [], open: () => {} })
  cleanups.push(() => direct.close())
  expect(direct.everConnected).toBe(true)
  const other = join(dir, 'other.json')
  mkdirSync(other)
  const unread = await startDirect({ stateFile: other, installs: [], open: () => {} })
  cleanups.push(() => unread.close())
  expect(unread.everConnected).toBe(true)
  expect(statSync(other).isDirectory()).toBe(true)
})
