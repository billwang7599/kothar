// Import projects: each adapter reads where its engine worked from fixture history in a throwaway home folder, through
// the real local Machine (the shell script is what runs on a user's computer).
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localMachine } from '../machine.ts'
import type { Adapter } from '../shared.ts'
import { createClaudeCode } from './claude-code.ts'
import { createCodex } from './codex.ts'
import { parseHistoryLines, recentFoldersIn } from './history.ts'
import { createPi } from './pi.ts'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

const newHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'kothar-history-'))
  homes.push(home)
  return home
}

// A file at a path, last changed at `seconds`.
const put = (path: string, text: string, seconds: number) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  utimesSync(path, seconds, seconds)
}

const foldersOf = async (adapter: Adapter) => (await adapter.userSetup!(localMachine)).recentFolders ?? []

const SECRET = 'my private prompt text'

describe('Claude Code history', () => {
  it('lists each project folder once, newest first, from its newest session’s cwd', async () => {
    const home = newHome()
    const projects = join(home, '.claude', 'projects')
    const line = (cwd: string) => JSON.stringify({ type: 'user', cwd, message: { content: SECRET } })
    put(join(projects, '-work-app', 'a.jsonl'), `${JSON.stringify({ type: 'summary' })}\n${line('/work/app')}\n`, 1000)
    put(join(projects, '-work-app', 'b.jsonl'), `${line('/work/app')}\n`, 3000)
    put(join(projects, '-work-site', 'c.jsonl'), `${line('/work/my "site"')}\n`, 2000)
    // Garbled, empty and cwd-less sessions, and a stray file, are passed over.
    put(join(projects, '-broken', 'd.jsonl'), '{not json', 4000)
    put(join(projects, '-empty', 'e.jsonl'), '', 4000)
    put(join(projects, '-nocwd', 'f.jsonl'), JSON.stringify({ type: 'summary' }), 4000)
    put(join(projects, 'notes.txt'), 'x', 4000)
    const folders = await foldersOf(createClaudeCode({ env: {}, home }))
    expect(folders).toEqual([
      { path: '/work/app', at: new Date(3_000_000).toISOString() },
      { path: '/work/my "site"', at: new Date(2_000_000).toISOString() },
    ])
    expect(JSON.stringify(folders)).not.toContain(SECRET)
  })

  it('follows CLAUDE_CONFIG_DIR', async () => {
    const home = newHome()
    put(join(home, 'cfg', 'projects', '-x', 'a.jsonl'), JSON.stringify({ cwd: '/x' }), 1000)
    const folders = await foldersOf(createClaudeCode({ env: { CLAUDE_CONFIG_DIR: join(home, 'cfg') }, home }))
    expect(folders.map((f) => f.path)).toEqual(['/x'])
  })

  it('finds nothing without history', async () => {
    expect(await foldersOf(createClaudeCode({ env: {}, home: newHome() }))).toEqual([])
  })
})

describe('Codex history', () => {
  it('reads session_meta’s cwd from each rollout file’s first line', async () => {
    const home = newHome()
    const sessions = join(home, '.codex', 'sessions')
    const meta = (cwd: string) =>
      `${JSON.stringify({ type: 'session_meta', payload: { id: 'x', cwd, instructions: SECRET } })}\n` +
      `${JSON.stringify({ type: 'response_item', payload: { cwd: '/not/this', text: SECRET } })}\n`
    put(join(sessions, '2026', '11', '01', 'rollout-2026-11-01T10-00-00-a.jsonl'), meta('/code/api'), 1000)
    put(join(sessions, '2026', '11', '02', 'rollout-2026-11-02T10-00-00-b.jsonl'), meta('/code/web'), 2000)
    put(join(sessions, '2026', '11', '03', 'rollout-2026-11-03T10-00-00-c.jsonl'), meta('/code/api'), 3000)
    put(join(sessions, '2026', '11', '03', 'rollout-2026-11-03T11-00-00-d.jsonl'), 'garbled', 4000)
    put(join(sessions, '2026', '11', '03', 'other.jsonl'), meta('/code/other'), 4000)
    const folders = await foldersOf(createCodex({ env: {}, home }))
    expect(folders.map((f) => f.path)).toEqual(['/code/api', '/code/web'])
    expect(folders[0]!.at).toBe(new Date(3_000_000).toISOString())
  })

  it('follows CODEX_HOME and finds nothing when it’s missing', async () => {
    const home = newHome()
    expect(await foldersOf(createCodex({ env: { CODEX_HOME: join(home, 'none') }, home }))).toEqual([])
  })
})

describe('pi history', () => {
  it('reads the session header’s cwd', async () => {
    const home = newHome()
    const header = JSON.stringify({ type: 'session', id: 'x', timestamp: '2026-01-01T00:00:00Z', cwd: '/pi/proj' })
    put(join(home, '.pi', 'agent', 'sessions', '--pi-proj--', 's.jsonl'), `${header}\n`, 5000)
    expect(await foldersOf(createPi({ env: {}, home }))).toEqual([
      { path: '/pi/proj', at: new Date(5_000_000).toISOString() },
    ])
  })
})

describe('parseHistoryLines', () => {
  it('keeps each folder at its latest time and skips what it can’t read', () => {
    const lines = ['10\t"cwd":"/a/"', '30\t"cwd":"/a"', '20\t"cwd": "/b"', 'x\t"cwd":"/c"', '40\t"cwd":"rel"', '50\t"cwd":"/d', 'junk', '']
    expect(parseHistoryLines(lines.join('\n'))).toEqual([
      { path: '/a', at: new Date(30_000).toISOString() },
      { path: '/b', at: new Date(20_000).toISOString() },
    ])
  })

  it('finds nothing when the script can’t run', async () => {
    const failing = { ...localMachine, run: () => Promise.reject(new Error('no shell')) }
    expect(await recentFoldersIn(failing, { kind: 'perProject', root: '/nowhere' })).toEqual([])
  })
})
