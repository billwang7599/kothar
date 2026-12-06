import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach } from 'vitest'
import type { ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import { startCore } from '@kothar/core/main'
import type { Adapter, ClientMessage, CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { createNotesExtension } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// Each session's Kothar MCP token, newest last, so a test can call the notes tools as an agent would.
const tokens: string[] = []
const idle: Adapter = {
  id: 'idle',
  kotharMcp: true,
  detect: async () => ({ installed: true, signedIn: true }),
  start: (_machine, options) => {
    if (options.kotharMcp) tokens.push(options.kotharMcp.token)
    return { prompt() {}, interrupt() {}, respond() {}, close() {} }
  },
}

/** A core with only Notes and one space, "Shop": helpers to write notes, draw the popup, and act in it. */
export async function startNotes(options: { now?: () => number } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notes-pr-')))
  const kothar = await startCore({
    env: { KOTHAR_ENGINE: 'idle', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' },
    adapters: [idle],
    extensions: [createNotesExtension({ pollMs: 50, ...options })],
    machine: sandboxingMachine,
  })
  cleanups.push(async () => {
    await kothar.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  const { core } = kothar
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (message: ClientMessage) => core.handle(message, (m) => messages.push(m))
  handle({ type: 'chat.create', name: 'Shop' })
  const chatId = core.chats().findLast((c) => c.name === 'Shop')!.id
  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    return path
  }
  const global = (file: string, text: string) => write(join(garage, 'extensions', 'notes', file), text)
  const space = (file: string, text: string) => write(join(garage, 'chats', chatId, 'notes', file), text)
  const shown = () => messages.filter((m) => m.type === 'extension.panel' && m.chatId === chatId)
  const panel = async (request?: { action?: { name: string; value?: unknown }; opened?: true }): Promise<ExtensionView> => {
    const seen = shown().length
    const where = { chatId, extension: 'notes', panel: 'notes' }
    handle(
      request?.action
        ? ({ type: 'extension.panel.action', ...where, action: request.action } as ClientMessage)
        : ({ type: 'extension.panel.get', ...where, ...(request?.opened && { opened: true }) } as ClientMessage),
    )
    await until(() => shown().length > seen, { tries: 600 })
    const last = shown().at(-1)
    if (last?.type !== 'extension.panel' || !last.view) throw new Error('no view')
    return last.view
  }
  const act = (name: string, value?: unknown) => panel({ action: { name, ...(value !== undefined && { value }) } })
  const tool = async (name: string, args: object = {}) => {
    handle({ type: 'chat.send', chatId, text: 'Go' })
    const response = await fetch(`http://127.0.0.1:${kothar.port}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.at(-1)}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const { result } = JSON.parse(await response.text())
    handle({ type: 'chat.interrupt', chatId })
    return { isError: result.isError === true, text: result.content[0].text as string }
  }
  // Another space, by name: its id.
  const create = (name: string) => {
    handle({ type: 'chat.create', name })
    return core.chats().findLast((c) => c.name === name)!.id
  }
  return { garage, chatId, global, space, panel, act, tool, handle, create, notesDir: join(garage, 'extensions', 'notes') }
}

/** Every node in a view, the view first. */
export const viewsIn = (view: ExtensionView): ExtensionView[] => {
  const kids =
    view.type === 'stack' || view.type === 'row' || view.type === 'card' ? view.children : view.type === 'split' ? [view.side, view.main] : []
  return [view, ...kids.flatMap(viewsIn)]
}
export const textsIn = (view: ExtensionView) => viewsIn(view).flatMap((v) => (v.type === 'text' ? [v.text] : []))
export const buttonsIn = (view: ExtensionView) => viewsIn(view).flatMap((v) => (v.type === 'button' ? [v] : []))
export const listsIn = (view: ExtensionView) => viewsIn(view).flatMap((v) => (v.type === 'list' ? [v] : []))
export const rowsOf = (view: ExtensionView, label: string): ExtensionListItem[] => listsIn(view).find((l) => l.label === label)?.items ?? []
export const editorIn = (view: ExtensionView) => viewsIn(view).find((v) => v.type === 'editor')
export { until }
