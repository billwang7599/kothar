// Updating an extension while Kothar runs, in a process of its own: one that freezes it, and what many updates keep.
import { fork } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { stuckExtensions } from './extension-starting.ts'
import { communityDir } from './installed-items.ts'
import { finishUpdates } from './kept-version.ts'
import { liveExtensions } from './test-live-extensions.ts'
import { until } from './test-wait.ts'

const live = liveExtensions()
const cleanups: (() => void)[] = []
afterEach(async () => {
  await live.cleanUp()
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
})

function kothar(mode: 'freeze' | 'memory') {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-update-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const proc = fork(join(import.meta.dirname, 'extension-update.child.ts'), [mode, garage], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--expose-gc'] })
  const exited = new Promise((resolve) => proc.once('exit', resolve))
  const said: Record<string, unknown>[] = []
  proc.on('message', (message) => said.push(message as Record<string, unknown>))
  return { garage, proc, exited, said }
}

it('a new version that never finishes loading freezes Kothar once: the next start opens with the extension off', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { garage, proc, exited, said } = kothar('freeze')
  // Its note names it while its code runs, which the first version's did too.
  await until(() => said.length > 0 && stuckExtensions(garage).includes('one') && JSON.parse(readFileSync(join(communityDir(garage), 'one', 'manifest.json'), 'utf8')).version === '1.1.0')
  proc.kill('SIGKILL')
  await exited
  finishUpdates(garage)
  const t = await live.open(garage)
  expect(t.info('one')).toMatchObject({ enabled: false, community: { froze: true, version: '1.1.0' } })
  expect(t.info('one')!.community).not.toHaveProperty('running')
  expect(t.core.startupNotices()).toEqual(['Extension one is off: it froze Kothar last time it started. Turn it on again in Settings.'])
})

it('keeps little of each version it replaced', async () => {
  const { exited, said } = kothar('memory')
  await exited
  // A small extension's: Node never lets go of code it imported, so some is kept (extension-documentation says so).
  expect(said).toEqual([{ perUpdate: expect.any(Number) }])
  expect(said[0]!.perUpdate).toBeLessThan(200_000)
}, 60_000)
