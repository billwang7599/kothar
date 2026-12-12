import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionPanel } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadExtensions, panelTabOf } from './extensions.ts'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function extensionsDir(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-extensions-'))
  dirs.push(dir)
  for (const [id, source] of Object.entries(files)) {
    mkdirSync(join(dir, id))
    writeFileSync(join(dir, id, 'index.ts'), source)
  }
  return dir
}

const declare = (id: string, extra = '') =>
  `export default { id: '${id}', name: 'Extension ${id}', description: '', enabledByDefault: true${extra} }`

it("loads each folder's index.ts in name order, listing a broken extension under its folder with why", async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const dir = extensionsDir({
    beta: declare('beta'),
    alpha: `import type { Extension } from '@kothar/extension-api'\nconst extension: Extension = ${declare('alpha').slice(15)}\nexport default extension`,
    throws: `throw new Error('boom')`,
    'no-default': `export const extension = 1`,
    renamed: declare('other'),
    reserved: declare('reserved', `, settings: [{ key: 'enabled', label: 'On', type: 'boolean', default: true }]`),
  })
  mkdirSync(join(dir, 'empty'))
  writeFileSync(join(dir, 'tsconfig.json'), '{}')

  const { extensions, brokenExtensions } = await loadExtensions(dir)
  expect(extensions.map((extension) => extension.id)).toEqual(['alpha', 'beta'])
  expect(brokenExtensions).toEqual([
    { id: 'no-default', loadError: 'it has no default export' },
    { id: 'renamed', loadError: `its id "other" is not its folder's name` },
    { id: 'reserved', loadError: '"enabled" is not a setting key' },
    { id: 'throws', loadError: 'boom' },
  ])
  const reported = errors.mock.calls.map(([message]) => String(message))
  expect(reported).toHaveLength(4)
  for (const id of ['throws', 'no-default', 'renamed', 'reserved']) {
    expect(reported.some((message) => message.includes(join(dir, id)))).toBe(true)
  }
  expect(reported.find((message) => message.includes('throws'))).toContain('boom')
})

it('says which package an extension is missing and how to install it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const dir = extensionsDir({
    imports: `import '@kothar-test/absent-package'\n${declare('imports')}`,
    resolves: `import { createRequire } from 'node:module'\ncreateRequire(import.meta.url).resolve('absent-package/package.json')\n${declare('resolves')}`,
  })
  const install = 'Run npm install in the Kothar folder, then restart Kothar.'
  expect((await loadExtensions(dir)).brokenExtensions).toEqual([
    { id: 'imports', loadError: `@kothar-test/absent-package isn't installed. ${install}` },
    { id: 'resolves', loadError: `absent-package isn't installed. ${install}` },
  ])
})

// A bundled community extension: a pinned release's manifest.json and main.mjs, as extensions/bundled.json lists.
function bundledDir(dir: string, id: string, main: string, uses: string[], manifestId = id) {
  mkdirSync(join(dir, id))
  const manifest = { id: manifestId, name: `Bundled ${id}`, version: '1.0.0', author: 'Kothar', description: 'A test.', api: 1, uses }
  writeFileSync(join(dir, id, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, id, 'main.mjs'), main)
}

describe('bundled community extensions', () => {
  const main = (id: string, extra = '') => `${declare(id, extra)}\n`

  it('loads a folder of manifest.json and main.mjs beside source extensions, keeping its manifest', async () => {
    const dir = extensionsDir({ alpha: declare('alpha') })
    bundledDir(dir, 'shipped', main('shipped', `, panels: [{ id: 'p', render: () => ({ type: 'empty', text: '' }) }]`), ['panels'])
    const { extensions, brokenExtensions, bundled } = await loadExtensions(dir)
    expect(extensions.map((extension) => extension.id)).toEqual(['alpha', 'shipped'])
    expect(brokenExtensions).toEqual([])
    expect([...bundled.keys()]).toEqual(['shipped'])
    expect(bundled.get('shipped')?.uses).toEqual(['panels'])
  })

  it("refuses one that does more than its manifest lists, or that isn't the extension its manifest names", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const dir = extensionsDir({})
    bundledDir(dir, 'fields', main('fields', `, panels: [{ id: 'p', render: () => ({ type: 'empty', text: '' }) }]`), [])
    bundledDir(dir, 'node', `import { execFileSync } from 'node:child_process'\nexecFileSync\n${main('node')}`, [])
    bundledDir(dir, 'named', main('named'), [], 'other')
    bundledDir(dir, 'broken', main('broken'), ['no-such-use'])
    const { extensions, brokenExtensions, bundled } = await loadExtensions(dir)
    expect(extensions).toEqual([])
    expect(bundled.size).toBe(0)
    expect(Object.fromEntries(brokenExtensions.map(({ id, loadError }) => [id, loadError]))).toEqual({
      broken: expect.stringContaining('no-such-use'),
      fields: 'it uses "panels" without listing it in its manifest',
      named: 'its manifest calls it "other"',
      node: expect.stringContaining(`its main.mjs uses Node's own APIs for "run"`),
    })
  })
})

it('finds no extensions in a missing folder', async () => {
  expect(await loadExtensions(join(tmpdir(), 'kothar-no-such-extensions'))).toEqual({ extensions: [], brokenExtensions: [], bundled: new Map() })
})

describe('panelTabOf', () => {
  it("passes on a panel's placement, keys and launcher, and nothing of the wrong kind", () => {
    const render = () => ({ type: 'empty' as const, text: '' })
    expect(panelTabOf('notes', { id: 'n', title: 'Notes', placement: 'popup', shortcut: ' Mod+Shift+N ', launcher: true, render }, 'Notes')).toEqual({
      extension: 'notes',
      id: 'n',
      title: 'Notes',
      placement: 'popup',
      shortcut: 'Mod+Shift+N',
      launcher: true,
    })
    const odd = { id: 'g', title: 'Git', placement: 'window', shortcut: 4, launcher: 'yes', render } as unknown as ExtensionPanel
    expect(panelTabOf('git', odd, 'Git')).toEqual({ extension: 'git', id: 'g', title: 'Git' })
  })

  it("passes on an icon Kothar draws and drops one it doesn't, so the tab falls back to a letter", () => {
    const render = () => ({ type: 'empty' as const, text: '' })
    expect(panelTabOf('git', { id: 'g', title: 'Git', icon: 'diff', render }, 'Git')).toEqual({ extension: 'git', id: 'g', title: 'Git', icon: 'diff' })
    const unknown = { id: 'g', title: 'Changes', icon: 'rocket', render } as unknown as ExtensionPanel
    expect(panelTabOf('git', unknown, 'Git')).toEqual({ extension: 'git', id: 'g', title: 'Git' })
    const notText = { id: 'g', title: 'Changes', icon: { svg: '<svg/>' }, render } as unknown as ExtensionPanel
    expect(panelTabOf('git', notText, 'Git')).toEqual({ extension: 'git', id: 'g', title: 'Git' })
  })

  it("drops the old 'context' placement (the Context tab is gone): such a panel is a plain tab", () => {
    const old = { id: 'pinned', title: 'Pinned', placement: 'context', render: () => ({ type: 'text', text: '' }) } as unknown as ExtensionPanel
    const tab = panelTabOf('memory', old, 'Memory Tree')
    expect(tab).not.toHaveProperty('placement')
    expect(tab).toMatchObject({ extension: 'memory', id: 'pinned' })
  })

  it('keeps a header button as one, with its icon and title, and no keys or launcher', () => {
    const render = () => ({ type: 'text' as const, text: '' })
    const tab = panelTabOf('bookmarks', { id: 'list', title: 'Bookmarks', icon: 'bookmark', placement: 'header', shortcut: 'Mod+Shift+B', launcher: true, render }, 'Bookmarks')
    expect(tab).toEqual({ extension: 'bookmarks', id: 'list', title: 'Bookmarks', icon: 'bookmark', placement: 'header' })
  })

  it("calls a tab, a dock shown as a tab and a launcher by the extension's name, whatever the panel's title says", () => {
    const render = () => ({ type: 'empty' as const, text: '' })
    const name = (panel: Omit<ExtensionPanel, 'id' | 'render'>) => panelTabOf('git', { id: 'p', render, ...panel }, 'Git').title
    expect(name({ title: 'Changes' })).toBe('Git')
    expect(name({ title: 'Changes', placement: 'tab' })).toBe('Git')
    expect(name({ title: 'Report', placement: 'dock' })).toBe('Git')
    expect(name({ title: 'Library', placement: 'popup', launcher: true })).toBe('Git')
    expect(name({})).toBe('Git')
    // A popup or dock the sidebars don't list keeps its own heading, and falls back to the name without one.
    expect(name({ title: 'Branches', placement: 'popup' })).toBe('Branches')
    expect(name({ title: 'Report', placement: 'dock', tab: false })).toBe('Report')
    expect(name({ title: '  ', placement: 'popup' })).toBe('Git')
    expect(name({ placement: 'popup' })).toBe('Git')
  })

  it('gives every stock panel an icon', async () => {
    const { existsSync, readdirSync } = await import('node:fs')
    const root = new URL('../../../extensions/', import.meta.url)
    const ids = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules').map((d) => d.name)
    let checked = 0
    for (const id of ids) {
      // A bundled community extension (extensions/bundled.json) is its release's main.mjs.
      const entry = existsSync(new URL(`${id}/index.ts`, root)) ? new URL(`${id}/index.ts`, root) : new URL(`${id}/main.mjs`, root)
      const extension: { panels?: ExtensionPanel[]; icons?: Record<string, string> } | undefined = (await import(entry.href)).default
      for (const panel of extension?.panels ?? []) {
        // Its own icons (Extension.icons) count, as Kothar draws them.
        expect(panelTabOf({ id, ...(extension?.icons && { icons: extension.icons }) }, panel, id).icon, `${id}/${panel.id}`).toBeDefined()
        checked++
      }
    }
    expect(checked).toBeGreaterThanOrEqual(13)
  })
})
