import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Chat } from './chat.ts'
import { openGit } from './git.ts'
import { migrateToInPlace } from './git-mode-migration.ts'
import type { ChatInfo, Machine } from './shared.ts'
import { openTurnFiles } from './turn-files.ts'

// git status and git diff may take the index's lock to save what they looked up, and an agent's commit at that moment
// then fails. Kothar's own reads say not to.
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function recordingGit() {
  const ran: { command: string; env: Record<string, string> | undefined }[] = []
  const run: Machine['run'] = async (_, args, { env }) => {
    ran.push({ command: args[2]!, env })
    return { code: 0, stdout: '', stderr: '' }
  }
  return { machine: { run }, ran }
}

const NO_LOCK = { GIT_OPTIONAL_LOCKS: '0' }

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-git-'))
  dirs.push(dir)
  return dir
}

describe("Kothar's own git reads", () => {
  it("leave the index's lock alone as a turn starts and ends", async () => {
    const dir = tempDir()
    const { machine, ran } = recordingGit()
    const files = openTurnFiles({ machine })
    const chat = { dir } as Chat
    files.opened(chat, dir, [{ path: dir, folder: dir, git: true }])
    files.command(chat)
    await files.collect(chat, 'k')
    expect(ran).toEqual([{ command: 'status', env: NO_LOCK }, { command: 'status', env: NO_LOCK }])
  })

  it('leave it alone when summing up, merging or removing worktrees, and commands that write are as they were', async () => {
    const { machine, ran } = recordingGit()
    const { run, tryRun } = openGit(machine)
    await run('/repo', ['status', '--porcelain'])
    await tryRun('/repo', ['diff', '--numstat'])
    await run('/repo', ['commit', '-m', 'x'])
    await run('/repo', ['merge', 'branch'])
    expect(ran.map(({ command, env }) => [command, env])).toEqual([['status', NO_LOCK], ['diff', NO_LOCK], ['commit', undefined], ['merge', undefined]])
  })

  it('leave it alone when an older install moves to editing in the folder', async () => {
    const dir = tempDir()
    const { machine, ran } = recordingGit()
    const info = { worktrees: { [dir]: { path: dir, branch: 'kothar/x' } } } as unknown as ChatInfo
    await migrateToInPlace({ settings: { engines: {}, gitMode: 'worktree' }, save: () => {}, spaces: [{ info }], updateChat: () => {}, machine, changed: () => {} })
    expect(ran[0]).toEqual({ command: 'status', env: NO_LOCK })
  })
})
