// Import from your setup: the engines' servers, skills and instructions joined into one list each, and the servers
// marked with what they need from the user.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { openImportProjects } from './import-projects.ts'
import { localMachine } from './machine.ts'
import { MASKED_LINE_CASES } from './masked-line-cases.ts'
import { attentionOf, joinSetups, maskedLine, maskedParts, missingPrograms } from './setup-detect.ts'
import type { Adapter, Machine, UserSetup } from './shared.ts'

// The quickest of three runs of the same work, in ms: a busy machine (CI, other suites) slows one run, not the code.
const bestOfThree = (work: () => void) =>
  Math.min(
    ...[0, 1, 2].map(() => {
      const started = performance.now()
      work()
      return performance.now() - started
    }),
  )

// How many times longer `work` takes on input four times as long, each length at its best of five, taken in turn: about
// 4 when time grows with the length, 16 when it grows with its square. A ratio, so a slow machine gets the same answer.
const growthOver4x = (work: (repeats: number) => void) => {
  const timed = (repeats: number) => {
    const started = performance.now()
    work(repeats)
    return performance.now() - started
  }
  const rounds = [0, 1, 2, 3, 4].map(() => ({ short: timed(5_000), long: timed(20_000) }))
  return Math.min(...rounds.map((r) => r.long)) / Math.min(...rounds.map((r) => r.short))
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const newHome = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-setup-join-')))
  roots.push(home)
  return home
}

describe('what a server needs', () => {
  it('names keys taken from the shell, and secret-named values left as placeholders', () => {
    expect(attentionOf({ name: 'a', file: '/f', transport: 'stdio', command: 'a', env: { API_KEY: '<your-key>', MODE: 'fast', T: '${TOKEN}' } })).toEqual([
      { kind: 'token', text: 'Needs API_KEY, TOKEN' },
    ])
    expect(attentionOf({ name: 'a', file: '/f', transport: 'stdio', command: 'a', env: { API_KEY: 'sk-real' } })).toEqual([])
  })

  it('expects a remote server with no headers to ask for a sign-in', () => {
    expect(attentionOf({ name: 'r', file: '/f', transport: 'http', url: 'https://x' })).toEqual([{ kind: 'signIn', text: 'May ask you to sign in' }])
    expect(attentionOf({ name: 'r', file: '/f', transport: 'http', url: 'https://x', headers: { Authorization: 'Bearer abc' } })).toEqual([])
  })

  it('finds programs that aren’t installed, and never looks inside a guarded folder', async () => {
    const home = newHome()
    const tool = join(home, 'bin', 'tool')
    mkdirSync(join(home, 'bin'))
    writeFileSync(tool, '#!/bin/sh\n')
    chmodSync(tool, 0o755)
    const guarded = join(home, 'Documents')
    const missing = await missingPrograms(['sh', tool, join(home, 'gone'), 'no-such-program-kothar', join(guarded, 'server')], {
      machine: localMachine,
      home,
      prompted: [guarded],
    })
    expect([...missing].sort()).toEqual([join(home, 'gone'), 'no-such-program-kothar'].sort())
  })

  it('says nothing is missing when the check can’t run', async () => {
    const broken: Machine = { ...localMachine, run: async () => ({ code: 1, stdout: 'x\n', stderr: '' }) }
    expect(await missingPrograms(['x'], { machine: broken, home: '/', prompted: [] })).toEqual(new Set())
  })
})

describe('a server’s line as Import lists it', () => {
  it.each(MASKED_LINE_CASES)('%j shows as %s', (parts, shown) => {
    expect(maskedParts(parts)).toBe(shown)
  })
  it('masks a command or an address the same way', () => {
    expect(maskedLine({ name: 's', file: '/f', transport: 'stdio', command: 'server', args: ['--password', 'two words'] })).toBe('server --password •••')
    expect(maskedLine({ name: 's', file: '/f', transport: 'http', url: 'https://tok3nvalue@host/mcp' })).toBe('https://•••@host/mcp')
  })
  it('stays fast on a very long argument', () => {
    const long = ['key', 'a', '-', '=', ':', '@', '/', '://'].map((piece) => piece.repeat(20_000))
    expect(bestOfThree(() => long.forEach((arg) => maskedParts(['server', '--header', arg, `--${arg}`, arg, `https://${arg}?${arg}`])))).toBeLessThan(500)
  })
  it('stays fast on a very long whole-command argument (spaces, quotes, flags, @, =, ;)', () => {
    const pieces = [' ', '" ', "' ", ' "a b', ' --token ', ' -H ', ' a=b', ' @', ';token=', '?pwd=', '"k":"']
    const mask = (repeats: number) => pieces.map((piece) => piece.repeat(repeats)).forEach((arg) => maskedParts(['sh', '-c', arg, arg]))
    expect(growthOver4x(mask)).toBeLessThan(10)
  })
  it('only changes what’s shown: the server keeps its real values', async () => {
    const server = { name: 's', file: '/f', transport: 'stdio' as const, command: 'npx', args: ['mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization: Bearer abc123def456'] }
    const setup = await joinSetups([{ id: 'claude-code' }], [{ mcpServers: [server] }], { machine: localMachine, home: newHome(), prompted: [] })
    expect(setup.servers[0]).toMatchObject({ args: ['mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization: Bearer abc123def456'], shown: 'npx mcp-remote https://x.dev/mcp --header Authorization: Bearer •••' })
  })
})

describe('joining engines’ setups', () => {
  it('lists a server, skills folder or instruction file found by two engines once, with both', async () => {
    const shared = { name: 'fs', file: '/a', transport: 'stdio' as const, command: 'sh', args: ['-c', 'x'] }
    const setups: UserSetup[] = [
      { mcpServers: [shared, { name: 'gone', file: '/a', transport: 'stdio', command: 'no-such-program-kothar' }], skills: [{ path: '/s', count: 2 }], instructions: [{ path: '/c.md', bytes: 3 }] },
      { mcpServers: [{ ...shared, name: 'files', file: '/b' }], skills: [{ path: '/s', count: 2 }] },
    ]
    const setup = await joinSetups([{ id: 'claude-code' }, { id: 'codex' }], setups, { machine: localMachine, home: newHome(), prompted: [] })
    expect(setup).toEqual({
      servers: [
        { ...shared, engines: ['claude-code', 'codex'], shown: 'sh -c x' },
        { name: 'gone', file: '/a', transport: 'stdio', command: 'no-such-program-kothar', engines: ['claude-code'], shown: 'no-such-program-kothar', attention: [{ kind: 'program', text: 'no-such-program-kothar isn’t installed' }] },
      ],
      skills: [{ path: '/s', count: 2, engines: ['claude-code', 'codex'] }],
      instructions: [{ path: '/c.md', bytes: 3, engines: ['claude-code'] }],
      commands: [],
    })
  })

  it('keeps what each engine leaves behind, under that engine', async () => {
    const setups: UserSetup[] = [{ left: [{ kind: 'hooks', count: 2 }] }, {}, { left: [{ kind: 'permissions', count: 1 }] }]
    const setup = await joinSetups([{ id: 'claude-code' }, { id: 'codex' }, { id: 'pi' }], setups, { machine: localMachine, home: newHome(), prompted: [] })
    expect(setup.left).toEqual([
      { kind: 'hooks', count: 2, engines: ['claude-code'] },
      { kind: 'permissions', count: 1, engines: ['pi'] },
    ])
  })

  it('suggests the folders an app an extension knows opened, under its name, beside the engines’', async () => {
    const home = newHome()
    const project = join(home, 'dev', 'webapp')
    mkdirSync(project, { recursive: true })
    const { scan } = openImportProjects({
      adapters: () => [],
      machine: localMachine,
      home,
      platform: 'linux',
      kothar: () => [],
      spaceFolders: () => [],
      temporary: [],
      found: () => [() => ({ source: 'Cursor', folders: [{ path: project, at: '2026-12-20T10:00:00.000Z' }, { path: 'relative/x', at: '2026-12-21T10:00:00.000Z' }] })],
    })
    expect((await scan()).folders).toEqual([{ path: realpathSync(project), name: 'webapp', engines: ['Cursor'], at: '2026-12-20T10:00:00.000Z', git: false }])
  })

  it('reads each engine’s setup once for projects and setup together', async () => {
    const home = newHome()
    let calls = 0
    const adapter: Adapter = {
      ...createFakeAdapter(),
      id: 'one',
      userSetup: async () => {
        calls++
        return { recentFolders: [], instructions: [{ path: '/i.md', bytes: 1 }] }
      },
    }
    const failing: Adapter = { ...createFakeAdapter(), id: 'two', userSetup: async () => Promise.reject(new Error('x')) }
    const { scan } = openImportProjects({ adapters: () => [adapter, failing], machine: localMachine, home, platform: 'linux', kothar: () => [], spaceFolders: () => [], temporary: [] })
    expect(await scan()).toEqual({ folders: [], setup: { servers: [], skills: [], instructions: [{ path: '/i.md', bytes: 1, engines: ['one'] }], commands: [] } })
    expect(calls).toBe(1)
  })
})
