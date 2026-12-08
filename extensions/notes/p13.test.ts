import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { startCore } from '@kothar/core/main'
import type { Adapter, ClientMessage, CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'
import { createNotesExtension, deletedLine, nameFromFile, parseNote } from './index.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const idle: Adapter = {
  id: 'idle',
  detect: async () => ({ installed: true, signedIn: true }),
  start: () => ({ prompt() {}, interrupt() {}, respond() {}, close() {} }),
}

async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-p13-')))
  const kothar = await startCore({
    env: { KOTHAR_ENGINE: 'idle', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' },
    adapters: [idle],
    extensions: [createNotesExtension({ pollMs: 50 })],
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
  const global = (file: string, text: string) => {
    const path = join(garage, 'extensions', 'notes', file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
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
  return { garage, global, panel }
}

const viewsIn = (view: ExtensionView): ExtensionView[] => {
  const kids =
    view.type === 'stack' || view.type === 'row' || view.type === 'card' ? view.children : view.type === 'split' ? [view.side, view.main] : []
  return [view, ...kids.flatMap(viewsIn)]
}
const textsIn = (view: ExtensionView) => viewsIn(view).flatMap((v) => (v.type === 'text' ? [v.text] : []))
const buttonsIn = (view: ExtensionView) => viewsIn(view).flatMap((v) => (v.type === 'button' ? [v.label] : []))
const searchIn = (view: ExtensionView) => viewsIn(view).find((v) => v.type === 'search')

it('opens from its launcher with an empty search and the last note quiet, so the search box has the keyboard', async () => {
  const { global, panel } = await start()
  global('ship.md', '---\nname: Ship\n---\n\nFriday')
  await panel()
  await panel({ action: { name: 'search', value: 'zzz' } })
  await panel({ action: { name: 'write', value: 'Friday, after lunch' } })
  const typing = searchIn(await panel({ action: { name: 'search', value: 'zzz' } }))
  expect(typing?.type === 'search' && [typing.value, !!typing.autofocus]).toEqual(['zzz', false])
  const reopened = await panel({ opened: true })
  const search = searchIn(reopened)
  expect(search?.type === 'search' && [search.value, !!search.autofocus]).toEqual(['', true])
  expect(search?.type === 'search' && typing?.type === 'search' && search.key !== typing.key).toBe(true)
  expect(reopened.type === 'split' && reopened.open).toBe(false)
})

it('stops autofocusing the search box once the note is typed in or renamed', async () => {
  const { global, panel } = await start()
  global('ship.md', '---\nname: Ship\n---\n\nFriday')
  const first = searchIn(await panel())
  expect(first?.type === 'search' && first.autofocus).toBe(true)
  const typed = searchIn(await panel({ action: { name: 'write', value: 'Friday!' } }))
  expect(typed?.type === 'search' && !!typed.autofocus).toBe(false)

  await panel({ opened: true })
  await panel({ action: { name: 'describe' } })
  const cancelled = searchIn(await panel({ action: { name: 'cancel' } }))
  expect(cancelled?.type === 'search' && !!cancelled.autofocus).toBe(false)
})

it('names the notes still linking to a deleted one, keeps Undo while searching, and drops it on the next action or reopen', async () => {
  const { global, panel } = await start()
  global('refunds.md', '---\nname: Refunds\n---\n\nPartial ones')
  global('release.md', '---\nname: Release\n---\n\nSee [[Refunds]]')
  global('other.md', '---\nname: Other\n---\n\nPlain')
  await panel()
  const deleted = await panel({ action: { name: 'delete', value: 'global:refunds.md' } })
  expect(textsIn(deleted)).toContain('Deleted “Refunds”. “Release” still links to it')
  expect(buttonsIn(await panel({ action: { name: 'search', value: 'ref' } }))).toContain('Undo')
  expect(buttonsIn(await panel({ action: { name: 'open', value: 'global:other.md' } }))).not.toContain('Undo')

  await panel({ action: { name: 'delete', value: 'global:other.md' } })
  expect(buttonsIn(await panel({ opened: true }))).not.toContain('Undo')
})

it('keeps Undo through the save an editor sends as its deleted note closes', async () => {
  const { global, panel } = await start()
  global('refunds.md', '---\nname: Refunds\n---\n\nPartial ones')
  await panel()
  await panel({ action: { name: 'delete', value: 'global:refunds.md' } })
  expect(buttonsIn(await panel({ action: { name: 'write', value: 'Partial ones, typed' } }))).toContain('Undo')
  const back = await panel({ action: { name: 'undo' } })
  expect(viewsIn(back).some((v) => v.type === 'heading' && v.text === 'Refunds')).toBe(true)
})

it('renames the open note in place from its heading, and edits its description apart', async () => {
  const { garage, global, panel } = await start()
  global('ship.md', '---\nname: Ship\n---\n\nFriday')
  const open = await panel({ action: { name: 'open', value: 'global:ship.md' } })
  // The heading renames in place; the ⋯'s Rename opens that field rather than a form.
  expect(viewsIn(open).find((v) => v.type === 'heading')).toMatchObject({ text: 'Ship', rename: 'rename-open' })
  const menu = viewsIn(open).find((v) => v.type === 'menu' && v.label === 'More for Ship')
  expect(menu?.type === 'menu' && menu.items).toContainEqual({ label: 'Rename', rename: 'rename-open' })
  expect(menu?.type === 'menu' && menu.items.some((i) => 'label' in i && i.label === 'Add description…')).toBe(true)
  expect(viewsIn(open).some((v) => v.type === 'form')).toBe(false)

  // Saving the field renames the note and keeps it open; an empty or unchanged name does nothing.
  const renamed = await panel({ action: { name: 'rename-open', value: 'Ship it' } })
  expect(viewsIn(renamed).find((v) => v.type === 'heading')).toMatchObject({ text: 'Ship it' })
  // The file follows the new name.
  const file = join(garage, 'extensions', 'notes', 'ship-it.md')
  expect(readFileSync(file, 'utf8')).toContain('name: Ship it')
  await panel({ action: { name: 'rename-open', value: '  ' } })
  expect(readFileSync(file, 'utf8')).toContain('name: Ship it')

  // The description has a one-field form of its own, which keeps the name.
  const form = viewsIn(await panel({ action: { name: 'describe' } })).find((v) => v.type === 'form')
  expect(form?.type === 'form' && form.fields.map((f) => f.name)).toEqual(['description'])
  expect(form?.type === 'form' && form.submit.label).toBe('Save')
  const described = await panel({ action: { name: 'described', value: { description: 'Friday release' } } })
  expect(viewsIn(described).some((v) => v.type === 'form')).toBe(false)
  expect(readFileSync(file, 'utf8')).toMatch(/name: Ship it[\s\S]*description: Friday release/)
  const again = viewsIn(described).find((v) => v.type === 'menu' && v.label === 'More for Ship it')
  expect(again?.type === 'menu' && again.items.some((i) => 'label' in i && i.label === 'Edit description…')).toBe(true)
})

it('names a slug-named file by its first heading, and keeps its file free of a name line when saved', async () => {
  expect(parseNote('# Supplier call notes\n\nTuesdays', 'thesis-deadlines.md').name).toBe('Supplier call notes')
  expect(parseNote('---\ntags: [a]\n---\n\n## Q3 *plan*\n', 'q3.md').name).toBe('Q3 plan')
  expect(nameFromFile('Meeting Notes.md', '# Weekly sync')).toBe('Meeting Notes')
  expect(nameFromFile('plain.md', 'No heading here')).toBe('plain')

  const { garage, global, panel } = await start()
  global('supplier-call.md', '# Supplier call notes\n\nTuesdays')
  const listed = await panel({ action: { name: 'open', value: 'global:supplier-call.md' } })
  expect(viewsIn(listed).some((v) => v.type === 'heading' && v.text === 'Supplier call notes')).toBe(true)
  await panel({ action: { name: 'write', value: '# Supplier call notes\n\nTuesdays and Fridays' } })
  expect(readFileSync(join(garage, 'extensions', 'notes', 'supplier-call.md'), 'utf8')).toBe('# Supplier call notes\n\nTuesdays and Fridays')
})

it('words the Undo line without a core', () => {
  expect(deletedLine('A', [])).toBe('Deleted “A”')
  expect(deletedLine('A', ['B', 'C'])).toBe('Deleted “A”. “B” and “C” still link to it')
  expect(deletedLine('A', ['B', 'C', 'D', 'E'])).toBe('Deleted “A”. “B”, “C” and 2 more still link to it')
})
