// A new server and its keys are saved together or not at all: a key left without its server would be another one's.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addDraft } from './add-servers.ts'
import { parsePaste } from './paste.ts'
import { openStore } from './store.ts'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

const NOW = new Date('2026-12-26T00:00:00Z')
const MINE = 'ghp_MINEMINEMINEMINEMINE'
const OTHER = 'ghp_OTHEROTHEROTHEROTHER'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-mcp-add-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = (name: string) => join(dir, name)
  // Adds a server called github that runs command, with a key if given.
  const add = (store: ReturnType<typeof openStore>, command: string, key?: string) =>
    addDraft(store, parsePaste(JSON.stringify({ mcpServers: { github: { command, args: [], ...(key && { env: { GITHUB_TOKEN: key } }) } } }))[0]!, NOW).server
  const refused = (run: () => unknown) => {
    try {
      run()
    } catch (error) {
      return String(error)
    }
    throw new Error('It was added')
  }
  // A folder in a file's place can't be read or written, whoever runs this. Returns what puts the file back.
  const block = (name: string) => {
    const kept = file(`${name}.kept`)
    let had = true
    try {
      renameSync(file(name), kept)
    } catch {
      had = false
    }
    mkdirSync(file(name))
    return () => {
      rmSync(file(name), { recursive: true })
      if (had) renameSync(kept, file(name))
    }
  }
  // Only the save fails: the file it's written to first can't be made.
  const failSave = (name: string) => block(`${name}.${process.pid}.tmp`)
  const keysFile = () => readFileSync(file('secrets.json'), 'utf8')
  return { open: () => openStore(dir), file, add, refused, block, failSave, keysFile }
}

describe('a server that can’t be added', () => {
  it('leaves the key of the one the user has under that name, when Kothar started unable to read the list', () => {
    const t = setup()
    t.add(t.open(), 'mine', MINE)
    const unblock = t.block('servers.json')
    const store = t.open()
    const said = t.refused(() => t.add(store, 'other', OTHER))
    expect(said).toMatch(/can't read your MCP servers just now.*nothing was changed/)
    expect(said).not.toContain(OTHER)
    unblock()
    expect(store.servers().map((s) => [s.id, s.command])).toEqual([['github', 'mine']])
    expect(store.secrets('github')).toEqual({ env: { GITHUB_TOKEN: MINE } })
  })

  it('leaves no key behind when the list can’t be saved after it', () => {
    const t = setup()
    const store = t.open()
    const unblock = t.failSave('servers.json')
    expect(t.refused(() => t.add(store, 'mine', MINE))).not.toContain(MINE)
    expect(t.keysFile()).not.toContain(MINE)
    expect(statSync(t.file('secrets.json')).mode & 0o777).toBe(0o600)
    unblock()
    const { id } = t.add(store, 'stranger')
    expect(id).toBe('github')
    expect(store.secrets(id)).toEqual({})
  })

  it('is not in the list when its key can’t be saved or the keys can’t be read', () => {
    for (const how of ['failSave', 'block'] as const) {
      const t = setup()
      const store = t.open()
      const unblock = t[how]('secrets.json')
      expect(t.refused(() => t.add(store, 'mine', MINE))).not.toContain(MINE)
      unblock()
      expect(store.servers()).toEqual([])
    }
  })
})

describe('a new server gets only its own keys', () => {
  it('whatever was left under its id, with keys of its own or without', () => {
    for (const key of [undefined, OTHER]) {
      const t = setup()
      const store = t.open()
      // As an older Kothar, or a sign-in that finished after its server was removed, leaves them.
      store.setSecrets('github', { env: { GITHUB_TOKEN: MINE, MORE: MINE }, oauth: { tokens: { access_token: MINE } } })
      store.setSecrets('kept', { env: { K: 'kept-key-1' } })
      const { id } = t.add(store, 'stranger', key)
      expect(store.secrets(id)).toEqual(key ? { env: { GITHUB_TOKEN: key } } : {})
      expect(store.secrets('kept')).toEqual({ env: { K: 'kept-key-1' } })
    }
  })

  it('and one with no keys writes no keys file', () => {
    const t = setup()
    t.add(t.open(), 'plain')
    expect(() => t.keysFile()).toThrow(/ENOENT/)
  })
})

it('a server that can’t be removed keeps its keys', () => {
  const t = setup()
  const store = t.open()
  const { id } = t.add(store, 'mine', MINE)
  const unblock = t.failSave('servers.json')
  t.refused(() => store.remove(id))
  unblock()
  expect(store.servers().map((s) => s.id)).toEqual([id])
  expect(store.secrets(id)).toEqual({ env: { GITHUB_TOKEN: MINE } })
  store.remove(id)
  expect(store.servers()).toEqual([])
  expect(store.secrets(id)).toEqual({})
})
