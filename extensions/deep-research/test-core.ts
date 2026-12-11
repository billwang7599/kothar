import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, onTestFinished } from 'vitest'
import type { ExtensionHost, ExtensionView } from '@kothar/extension-api'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import home from '../home/index.ts'
import { createDeepResearchExtension } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A core with Deep Research and Home on the fake engine, for driving the Research popup and the report dock. */
export async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-research-')))
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  let host: ExtensionHost | undefined
  const extension = createDeepResearchExtension()
  const onStart = extension.onStart!
  extension.onStart = (context) => {
    host = context.host
    return onStart(context)
  }
  const kothar = await startCore({ env, adapters: [createFakeAdapter([], 0)], extensions: [extension, home], machine: sandboxingMachine })
  cleanups.push(async () => {
    await kothar.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  const messages: CoreMessage[] = []
  kothar.core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => kothar.core.handle(m, (r) => messages.push(r)) as unknown as Promise<void> | undefined
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'extension.setEnabled', extensionId: 'deep-research', enabled: true })
  await until(() => host !== undefined && kothar.core.chats().some((c) => c.extension === 'home'))
  const main = kothar.core.chats().find((c) => c.extension === 'home')!.id
  const create = (name: string) => {
    handle({ type: 'chat.create', name })
    return kothar.core.chats().findLast((c) => c.name === name)!.id
  }
  const drawn = (chatId: string, panel: string) => messages.filter((m) => m.type === 'extension.panel' && m.chatId === chatId && m.panel === panel)
  const view = async (chatId: string, panel: string, action?: { name: string; value?: unknown }): Promise<ExtensionView> => {
    const seen = drawn(chatId, panel).length
    const where = { chatId, extension: 'deep-research', panel }
    await handle(action ? ({ type: 'extension.panel.action', ...where, action } as ClientMessage) : { type: 'extension.panel.get', ...where })
    if (action) await handle({ type: 'extension.panel.get', ...where })
    await until(() => drawn(chatId, panel).length > seen)
    const shown = drawn(chatId, panel).at(-1)
    if (shown?.type !== 'extension.panel' || !shown.view) throw new Error(shown?.type === 'extension.panel' ? shown.error : 'no view')
    return shown.view
  }
  const popup = (chatId: string, action?: { name: string; value?: unknown }) => view(chatId, 'history', action)
  const dock = (chatId: string) => view(chatId, 'report')
  const panels = (chatId: string) => {
    handle({ type: 'context.get', chatId })
    const listed = messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === chatId)
    return listed?.type === 'chat.extensions' ? listed.panels.filter((p) => p.extension === 'deep-research') : []
  }
  return { garage, messages, handle, main, create, popup, dock, panels, chat: (id: string) => kothar.core.chats().find((c) => c.id === id)!, host: () => host! }
}

/** Writes a run as the store saves one; with report, its report too. */
export function seedRun(garage: string, run: { id: string; spaceId: string; chatId?: string; question: string; phase: string; startedAt: string; report?: boolean; startedBy?: string }) {
  const dir = join(garage, 'chats', run.spaceId, 'deep-research')
  mkdirSync(dir, { recursive: true })
  const { report, ...rest } = run
  const record = {
    chatId: run.spaceId,
    depth: 'standard',
    round: 0,
    subQuestions: [],
    workers: [],
    findings: [],
    sources: {},
    limits: { parallel: 1, workers: 1, sources: 1, rounds: 0 },
    ...rest,
    ...(report && { summary: 'S' }),
  }
  writeFileSync(join(dir, `${run.id}.json`), JSON.stringify(record))
  if (report) writeFileSync(join(dir, `${run.id}.md`), `# ${run.question}\n\nThe answer.`)
}

export function nodes(view: ExtensionView): ExtensionView[] {
  const children = view.type === 'stack' || view.type === 'row' || view.type === 'card' || view.type === 'section' ? view.children : view.type === 'split' ? [view.side, view.main] : []
  return [view, ...children.flatMap(nodes)]
}
export const nodeOf = <T extends ExtensionView['type']>(view: ExtensionView, type: T) =>
  nodes(view).find((n): n is Extract<ExtensionView, { type: T }> => n.type === type)
export const listed = (view: ExtensionView) => nodeOf(view, 'list')?.items.map((i) => i.label) ?? []
export const button = (view: ExtensionView, label: string) => nodes(view).find((n): n is Extract<ExtensionView, { type: 'button' }> => n.type === 'button' && n.label === label)
export const texts = (view: ExtensionView) =>
  nodes(view).flatMap((n) => (n.type === 'text' || n.type === 'heading' || n.type === 'markdown' ? [n.text] : n.type === 'empty' ? [n.title ?? '', n.text] : []))

/** Runs the rest of the test with the machine's time zone set to zone, and puts it back after. */
export function inZone(zone: string) {
  const was = process.env.TZ
  process.env.TZ = zone
  onTestFinished(() => {
    if (was === undefined) delete process.env.TZ
    else process.env.TZ = was
  })
}
