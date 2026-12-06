import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionHost } from '@kothar/extension-api'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { ClientMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import artifacts from './artifacts/index.ts'
import deepResearch from './deep-research/index.ts'
import { createProcessesExtension } from './processes/index.ts'
import { createSecondOpinion } from './second-opinion/index.ts'

// The storage rule (docs/decisions.md, "A space's files live in its own folder"): everything that belongs to one space
// is in <garage>/chats/<space id>/, so deleting the space leaves nothing of it anywhere in the garage.

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

// Every file under dir, relative to it.
const filesUnder = (dir: string): string[] =>
  !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(path).map((f) => join(entry.name, f)) : [entry.name]
  })

it('deletes everything a space’s extensions kept for it with the space, and nothing of another space', async () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-space-storage-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  let host: ExtensionHost | undefined
  const processes = createProcessesExtension({ settleMs: 10 }).extension
  const secondOpinion = createSecondOpinion()
  const watcher = { id: 'watcher', name: 'Watcher', description: '', enabledByDefault: true, onStart: (context: { host: ExtensionHost }) => void (host = context.host) }
  const kothar = await startCore({
    env,
    adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Hi.' }], 0)],
    extensions: [artifacts, deepResearch, processes, secondOpinion, watcher],
    // Commands run unsandboxed here, as the sandbox is macOS-only.
    machine: { ...sandboxingMachine, spawn: (command, args, { sandbox: _sandbox, ...rest }) => sandboxingMachine.spawn(command, args, rest) },
  })
  cleanups.push(() => kothar.close(true))
  const { core } = kothar
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  for (const id of ['artifacts', 'deep-research', 'processes']) handle({ type: 'extension.setEnabled', extensionId: id, enabled: true })
  await until(() => host !== undefined)
  handle({ type: 'chat.create', name: 'Doomed' })
  handle({ type: 'chat.create', name: 'Kept' })
  const doomed = core.chats().find((c) => c.name === 'Doomed')!.id
  const kept = core.chats().find((c) => c.name === 'Kept')!.id
  // Each space's first message picks its work folder.
  for (const id of [doomed, kept]) handle({ type: 'chat.send', chatId: id, text: 'hi' })
  await until(() => core.chats().every((c) => c.status === 'idle') && [doomed, kept].every((id) => host!.space(id)?.workDir !== undefined))

  for (const id of [doomed, kept]) {
    // An artifact, a process's list and log, and a research run, each through the extension's own way in.
    await host!.callTool(id, 'create_artifact', { title: `Page of ${id}`, type: 'markdown', content: '# Hello' })
    await host!.callTool(id, 'start_process', { command: 'echo started', name: 'once' })
    const runs = join(garage, 'chats', id, 'deep-research')
    mkdirSync(runs, { recursive: true })
    const run = { id: `run-${id}`, spaceId: id, chatId: id, question: 'Why?', depth: 'quick', phase: 'done', startedAt: '2026-11-01T10:00:00.000Z' }
    writeFileSync(join(runs, `${run.id}.json`), JSON.stringify(run))
  }
  await until(() => existsSync(join(garage, 'chats', doomed, 'processes', 'processes.json')))
  await until(() => core.chats().every((c) => c.status === 'idle'))

  // Kept in the space's folder from the start: nothing named for it in any extension's own folder.
  expect(filesUnder(join(garage, 'extensions')).filter((f) => f.includes(doomed))).toEqual([])

  handle({ type: 'chat.delete', chatId: doomed })
  await until(() => !core.chats().some((c) => c.id === doomed))
  await until(() => !existsSync(join(garage, 'chats', doomed)))

  // Nothing in the garage is named for the deleted space, and no extension's own files still mention it.
  const left = filesUnder(garage)
  expect(left.filter((f) => f.includes(doomed))).toEqual([])
  const mentions = filesUnder(join(garage, 'extensions')).filter((f) => {
    const path = join(garage, 'extensions', f)
    return statSync(path).size < 1_000_000 && readFileSync(path, 'utf8').includes(doomed)
  })
  expect(mentions).toEqual([])
  // The other space keeps all of its own.
  const keptFiles = filesUnder(join(garage, 'chats', kept))
  expect(keptFiles).toEqual(expect.arrayContaining([expect.stringMatching(/^artifacts\//), 'processes/processes.json', `deep-research/run-${kept}.json`]))
})
