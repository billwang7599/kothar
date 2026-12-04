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
const textsOf = (view: ExtensionView) => views(view).flatMap((v) => (v.type === 'text' ? [v.text] : []))

// The tab lists checkouts, not files: the Viewed ticks live in the pop-out's file rows, and the tab's checkout row counts
// them.
// The tab's status line for the one checkout, which counts the files read once there are some.
const tabRow = async (draw: (id?: string) => Promise<ExtensionView>) =>
  views(await draw(PANEL)).find((v): v is Extract<ExtensionView, { type: 'text' }> => v.type === 'text' && v.text.includes('changed'))!
const viewedBadge = (line: { text: string }) => line.text.match(/(\d+ of \d+ read)$/)?.[1]

it("gives every file row in the pop-out a Read toggle that marks and unmarks it, counted in the tab's status line", async () => {
  const dir = repo()
  const { draw, act } = setup(dir)
  let view = await draw(REVIEW)
  for (const file of ['cart.ts', 'money.ts', 'refund.ts']) {
    expect(row(view, file).button).toMatchObject({ label: 'Mark as read', icon: 'check', pressed: false, hint: 'Mark as read' })
  }
  expect(viewedBadge(await tabRow(draw))).toBeUndefined()
  await act(row(view, 'cart.ts').button!.action, REVIEW)
  view = await draw(REVIEW)
  expect(row(view, 'cart.ts').button).toMatchObject({ label: 'Mark as unread', icon: 'check', pressed: true, hint: 'Mark as unread' })
  expect(row(view, 'cart.ts').badges ?? []).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining('read') }))
  expect(row(view, 'money.ts').button?.label).toBe('Mark as read')
  expect(textsOf(view)).toContainEqual(expect.stringMatching(/ · 1 of 3 read$/))
  expect(viewedBadge(await tabRow(draw))).toBe('1 of 3 read')
  await act(row(view, 'cart.ts').button!.action, REVIEW)
  view = await draw(REVIEW)
  expect(row(view, 'cart.ts').button?.label).toBe('Mark as read')
  expect(textsOf(view).some((t) => t.endsWith(' read'))).toBe(false)
})

it('clears the mark when the file changes again', async () => {
  const dir = repo()
  const { draw, act } = setup(dir)
  let view = await draw(REVIEW)
  await act(row(view, 'refund.ts').button!.action, REVIEW)
  await act(row(view, 'money.ts').button!.action, REVIEW)
  expect(viewedBadge(await tabRow(draw))).toBe('2 of 3 read')
  writeFileSync(join(dir, 'refund.ts'), 'export const c = 2\n')
  await act({ name: 'refresh' })
  view = await draw(REVIEW)
  expect(row(view, 'refund.ts').button?.label).toBe('Mark as read')
  expect(row(view, 'money.ts').button?.label).toBe('Mark as unread')
  expect(viewedBadge(await tabRow(draw))).toBe('1 of 3 read')
})

it('lists no files and no Read buttons in the tab: those are in the pop-out its card opens', async () => {
  const dir = repo()
  const { draw } = setup(dir)
  const tab = await draw(PANEL)
  const sections = views(tab).filter((v) => v.type === 'section')
  expect(sections.map((v) => (v.type === 'section' ? v.title : ''))).toEqual([basename(dir)])
  expect(sections[0]).toMatchObject({ popup: REVIEW, action: { name: 'popout' } })
  expect(views(tab).flatMap((v) => (v.type === 'list' ? v.items : []))).toEqual([])
  expect(views(tab).some((v) => v.type === 'button' && /viewed|read/i.test(v.label))).toBe(false)
})
