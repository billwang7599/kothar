import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionPanel } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { ClientMessage, CoreMessage } from './shared.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// A core with one extension whose popup, dock and tab each note when onOpen runs, and what each drew after it.
async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-panel-opened-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const heard: string[] = []
  let picked = 'nothing'
  const panel = (id: string, placement: ExtensionPanel['placement']): ExtensionPanel => ({
    id,
    title: id,
    placement,
    render: () => ({ type: 'text', text: `${id}: ${picked}` }),
    onAction: (action) => void (picked = String(action.value)),
    onOpen: (chat) => {
      heard.push(`${id} in ${chat.name}`)
      picked = 'the list'
    },
  })
  const extension: Extension = {
    id: 'test',
    name: 'Test extension',
    description: '',
    enabledByDefault: true,
    panels: [panel('pop', 'popup'), panel('side', 'dock'), panel('tab', 'tab'), { id: 'broken', title: 'Broken', placement: 'popup', render: () => ({ type: 'text', text: 'drawn anyway' }), onOpen: () => { throw new Error('boom') } }],
  }
  const core = openCore({ garage, adapters: [createFakeAdapter(() => [])], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => core.handle(m, (answer) => messages.push(answer)) as unknown as Promise<void> | undefined
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  await core.refreshEngines()
  handle({ type: 'chat.create', name: 'Site' })
  const chatId = core.chats().findLast((c) => c.name === 'Site')!.id
  const drawn = (id: string) => {
    const last = messages.findLast((m) => m.type === 'extension.panel' && m.panel === id)
    return last?.type === 'extension.panel' ? (last.view?.type === 'text' ? last.view.text : last.error) : undefined
  }
  const get = (id: string, opened?: true) => handle({ type: 'extension.panel.get', chatId, extension: 'test', panel: id, ...(opened && { opened }) })
  const act = (id: string, value: string) => handle({ type: 'extension.panel.action', chatId, extension: 'test', panel: id, action: { name: 'pick', value } })
  return { heard, drawn, get, act, messages }
}

it('tells a popup or dock the user opened it from its launcher or keys, before it draws', async () => {
  const t = await start()
  await t.act('pop', 'a report')
  await t.get('pop', true)
  expect(t.heard).toEqual(['pop in Site'])
  expect(t.drawn('pop')).toBe('pop: the list')
  await t.act('side', 'an artifact')
  await t.get('side', true)
  expect(t.heard).toEqual(['pop in Site', 'side in Site'])
  expect(t.drawn('side')).toBe('side: the list')
})

it('stays quiet when something else opened it: host.showPanel, a row’s or button’s popup, or a redraw', async () => {
  const t = await start()
  // A row's popup sends its action, then the popup asks for its view without opened.
  await t.act('pop', 'a report')
  await t.get('pop')
  expect(t.heard).toEqual([])
  expect(t.drawn('pop')).toBe('pop: a report')
})

it('never calls it for a tab, and draws the panel even when onOpen throws', async () => {
  const t = await start()
  await t.get('tab', true)
  expect(t.heard).toEqual([])
  await t.get('broken', true)
  expect(t.drawn('broken')).toBe('drawn anyway')
  expect(t.messages).toContainEqual(expect.objectContaining({ type: 'error', message: 'Test extension: boom' }))
})
