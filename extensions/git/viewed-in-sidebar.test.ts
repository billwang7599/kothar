import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ChatDetail, ExtensionContext, ExtensionHost, ExtensionListItem, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { createGitExtension, PANEL, REVIEW } from './index.ts'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })

// A repo with two files changed and one new.
function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-git-viewed-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  sh(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'cart.ts'), 'export const a = 1\n')
  writeFileSync(join(dir, 'money.ts'), 'export const b = 1\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'first')
  writeFileSync(join(dir, 'cart.ts'), 'export const a = 2\n')
  writeFileSync(join(dir, 'money.ts'), 'export const b = 2\n')
  writeFileSync(join(dir, 'refund.ts'), 'export const c = 1\n')
  return dir
}

// The Changes tab and its pop-out on one space, sharing one chat storage as the host gives them.
function setup(dir: string) {
  const files = new Map<string, string>()
  const storage = {
    read: (name: string) => files.get(name),
    write: (name: string, text: string) => void files.set(name, text),
    remove: (name: string) => void files.delete(name),
    list: () => [...files.keys()],
  } as unknown as ExtensionStorage
  const chat = { id: 's1', keepsContext: true } as unknown as ChatDetail
  const run: ExtensionHost['run'] = (command, args, options) => sandboxingMachine.run(command, args, { ...options, cwd: options?.cwd ?? process.cwd() })
  const host = {
    run,
    space: () => ({ id: 's1', checkouts: [], workerCheckouts: [], folders: [{ path: dir, git: true }] }),
    chatStorage: () => storage,
    spaceValues: () => ({ hideWhitespace: false }),
    chats: () => [chat],
    chat: () => chat,
    refresh: () => {},
    now: () => new Date('2026-11-29T00:00:00.000Z'),
  } as unknown as ExtensionHost
  const extension = createGitExtension()
  const context = { host, values: { cleanup: false } } as unknown as ExtensionContext
  const panel = (id: string) => extension.panels!.find((p) => p.id === id)!
  return {
    draw: (id = PANEL) => panel(id).render(chat, context) as Promise<ExtensionView>,
    act: (action: ExtensionListItem['action'], id = PANEL) => panel(id).onAction!(action!, chat, context),
  }
}

const views = (view: ExtensionView): ExtensionView[] => [
  view,
  ...('children' in view && Array.isArray(view.children) ? view.children.flatMap(views) : []),
  ...(view.type === 'split' ? [...views(view.side), ...views(view.main)] : []),
]
const row = (view: ExtensionView, path: string) => views(view).flatMap((v) => (v.type === 'list' ? v.items : [])).find((r) => r.label === path)!
const heading = (view: ExtensionView) => views(view).flatMap((v) => (v.type === 'section' ? (v.badges ?? []).map((b) => b.text) : []))

// The tab lists checkouts, not files: the Viewed ticks live in the pop-out's file rows, and the tab's checkout row counts
// them.
const tabRow = async (draw: (id?: string) => Promise<ExtensionView>) => views(await draw(PANEL)).flatMap((v) => (v.type === 'list' ? v.items : []))[0]!
const viewedBadge = (item: ExtensionListItem) => (item.badges ?? []).map((b) => b.text).find((t) => t.endsWith('viewed'))

it("gives every file row in the pop-out a Viewed toggle that marks and unmarks it, counted in the tab's checkout row", async () => {
  const dir = repo()
  const { draw, act } = setup(dir)
  let view = await draw(REVIEW)
  for (const file of ['cart.ts', 'money.ts', 'refund.ts']) {
    expect(row(view, file).button).toMatchObject({ label: 'Mark viewed', hint: expect.stringContaining(`Mark ${file} viewed`) })
  }
  expect(viewedBadge(await tabRow(draw))).toBeUndefined()
  await act(row(view, 'cart.ts').button!.action, REVIEW)
  view = await draw(REVIEW)
  expect(row(view, 'cart.ts').button?.label).toBe('✓ Viewed')
  expect(row(view, 'cart.ts').badges ?? []).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining('viewed') }))
  expect(row(view, 'money.ts').button?.label).toBe('Mark viewed')
  expect(heading(view)).toContain('1 of 3 viewed')
  expect(viewedBadge(await tabRow(draw))).toBe('1 of 3 viewed')
  await act(row(view, 'cart.ts').button!.action, REVIEW)
  view = await draw(REVIEW)
  expect(row(view, 'cart.ts').button?.label).toBe('Mark viewed')
  expect(heading(view).some((t) => t.endsWith('viewed'))).toBe(false)
})

it('clears the mark when the file changes again', async () => {
  const dir = repo()
  const { draw, act } = setup(dir)
  let view = await draw(REVIEW)
  await act(row(view, 'refund.ts').button!.action, REVIEW)
  await act(row(view, 'money.ts').button!.action, REVIEW)
  expect(viewedBadge(await tabRow(draw))).toBe('2 of 3 viewed')
  writeFileSync(join(dir, 'refund.ts'), 'export const c = 2\n')
  await act({ name: 'refresh' })
  view = await draw(REVIEW)
  expect(row(view, 'refund.ts').button?.label).toBe('Mark viewed')
  expect(row(view, 'money.ts').button?.label).toBe('✓ Viewed')
  expect(viewedBadge(await tabRow(draw))).toBe('1 of 3 viewed')
})

it('shows no files and no Viewed buttons in the tab', async () => {
  const dir = repo()
  const { draw } = setup(dir)
  const tab = await draw(PANEL)
  const items = views(tab).flatMap((v) => (v.type === 'list' ? v.items : []))
  expect(items.map((i) => i.label)).toEqual([basename(dir)])
  expect(items[0]!.button).toBeUndefined()
  expect(views(tab).some((v) => v.type === 'button' && /viewed/i.test(v.label))).toBe(false)
})
