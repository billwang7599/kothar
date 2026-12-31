import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionContext, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it, test } from 'vitest'
import { BUNDLED } from './catalog.ts'
import { openClients } from './clients.ts'
import { appsOf, cursorFolders, findImports, openImportChoice } from './imports.ts'
import { marketSection } from './market.ts'
import { pageAction } from './settings-actions.ts'
import { renderPage, type PageDeps, type PageState } from './settings-view.ts'
import { openStore } from './store.ts'

const now = new Date('2026-11-30T00:00:00.000Z')
const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (file: string, value: unknown) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

// A temp HOME with each app's config, and a project folder with its own.
function fixtures() {
  const home = temp('kothar-mcp-home-')
  const project = temp('kothar-mcp-project-')
  write(join(home, 'Library/Application Support/Claude/claude_desktop_config.json'), {
    mcpServers: { memory: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }, github: { command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: 'ghp_secret123' } } },
  })
  write(join(home, '.claude.json'), {
    numStartups: 3,
    mcpServers: { linear: { type: 'http', url: 'https://mcp.linear.app/mcp' } },
    projects: { '/Users/x/site': { mcpServers: { sentry: { type: 'sse', url: 'https://mcp.sentry.dev/sse' } } }, '/Users/x/empty': {} },
  })
  write(join(home, '.cursor/mcp.json'), { mcpServers: { 'memory-again': { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }, broken: { args: [] } } })
  write(join(project, '.mcp.json'), { mcpServers: { db: { command: 'uvx', args: ['db-mcp'] } } })
  write(join(project, '.cursor/mcp.json'), '{ not json')
  return { home, project }
}

describe('finding servers in other apps', () => {
  it('reads each app, both Claude Code shapes and project files, once per server', () => {
    const { home, project } = fixtures()
    const found = findImports(home, [project])
    expect(found.map((f) => [f.app, f.draft.name, f.draft.transport])).toEqual([
      ['Claude Desktop', 'memory', 'stdio'],
      ['Claude Desktop', 'github', 'stdio'],
      ['Claude Code', 'linear', 'http'],
      ['Claude Code', 'sentry', 'sse'],
      ['Claude Code', 'db', 'stdio'],
    ])
    expect(found[1]!.draft.env).toEqual({ GITHUB_TOKEN: 'ghp_secret123' })
    expect(appsOf(found)).toBe('Claude Desktop, Claude Code')
  })

  it('skips missing and malformed files without errors, and never writes to them', () => {
    const empty = temp('kothar-mcp-none-')
    expect(findImports(empty, [join(empty, 'nowhere')])).toEqual([])
    write(join(empty, '.claude.json'), '{"mcpServers": ')
    write(join(empty, '.cursor/mcp.json'), { mcpServers: 'nope' })
    expect(findImports(empty, [])).toEqual([])
    const { home, project } = fixtures()
    const before = readFileSync(join(home, '.claude.json'), 'utf8')
    findImports(home, [project])
    expect(readFileSync(join(home, '.claude.json'), 'utf8')).toBe(before)
  })

  it('remembers Don’t ask again', () => {
    const dir = temp('kothar-mcp-choice-')
    const choice = openImportChoice(() => join(dir, 'mcp'))
    expect(choice.dismissed()).toBe(false)
    choice.dismiss()
    expect(openImportChoice(() => join(dir, 'mcp')).dismissed()).toBe(true)
  })
})

function page(home: string, folders: string[]) {
  const dir = temp('kothar-mcp-import-')
  const store = openStore(dir)
  const clients = openClients({ store, home: tmpdir(), now: () => Date.now(), record: () => {}, idleMs: () => 60_000 })
  cleanups.push(() => clients.stopAll())
  const host = { now: () => now, refresh: () => {}, chats: () => [] } as unknown as ExtensionHost
  const choice = openImportChoice(() => dir)
  const imports = { find: () => findImports(home, folders), dismissed: choice.dismissed, dismiss: choice.dismiss }
  const deps: PageDeps = { store, clients, catalog: () => BUNDLED, host, imports, detect: async () => ({ kind: 'oauth' }) }
  const state: PageState = {}
  const view = () => JSON.stringify(renderPage(state, deps))
  const act = (name: string, value?: unknown) => pageAction({ name, ...(value !== undefined && { value: value as never }) }, state, deps)
  // The Tools tab, where servers are imported and added.
  const tools = marketSection(() => deps)
  const context = { host, values: {} } as ExtensionContext
  const tab = {
    items: () => tools.items([], context),
    offer: () => tools.offer!(context),
    view: async (item: string) => JSON.stringify(await tools.render(item, context)),
    act: (item: string, name: string, value?: unknown) => tools.onAction!({ name, ...(value !== undefined && { value: value as never }) }, item, context),
  }
  return { store, state, deps, view, act, tab }
}

describe('importing', () => {
  it('offers new servers once in the Tools tab, lists each ticked except ones already added, and copies the chosen ones', async () => {
    const { home, project } = fixtures()
    const p = page(home, [project])
    p.store.put({ id: 'memory', name: 'Memory', enabled: false, transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], approval: 'ask', spaces: 'all', addedAt: '' })
    // Settings no longer offers it: adding servers is the Tools tab's.
    expect(p.view()).not.toContain('Import')
    // Not a row of its own, nor a badge on one: a line above the list says how many, with Import.
    expect(p.tab.offer()).toEqual({ text: '4 servers to import from Claude Desktop and Claude Code', action: 'Import' })
    expect(p.tab.items().some((item) => item.id === 'import' || item.id === 'add-own')).toBe(false)
    const listed = await p.tab.view('import')
    expect(listed).toContain('"text":"Already added"')
    expect(listed).toContain('Import 4 servers')
    expect(listed).toContain('a file only you can read')
    const sentry = findImports(home, [project]).find((f) => f.draft.name === 'sentry')!
    await p.tab.act('import', 'importToggle', sentry.key)
    expect(await p.tab.view('import')).toContain('Import 3 servers')
    await p.tab.act('import', 'importRun')
    expect(p.store.servers().map((s) => [s.id, s.publisher, s.enabled])).toEqual([
      ['memory', undefined, false],
      ['github', 'Claude Desktop', false],
      ['linear', 'Claude Code', false],
      ['db', 'Claude Code', false],
    ])
    // Keys go to the secrets file, never servers.json; an own remote server got Sign in from PR 1's detection.
    expect(p.store.secrets('github').env).toEqual({ GITHUB_TOKEN: 'ghp_secret123' })
    expect(p.store.server('github')).toMatchObject({ env: {}, secretEnv: ['GITHUB_TOKEN'] })
    expect(p.store.server('linear')!.auth).toBe('oauth')
    // The imported servers' cards show under the list, and Settings lists them.
    expect(await p.tab.view('import')).toContain('"title":"linear"')
    expect(p.view()).toContain('"label":"db"')
    // Sentry is still new, so the offer stays until Don't ask again; then only the quiet button is left.
    expect(p.tab.offer()?.text).toBe('1 server to import from Claude Code')
    await p.tab.act('import', 'importDismiss')
    expect(p.tab.offer()).toBeUndefined()
    expect(await p.tab.view('add-own')).toContain('Import from other apps…')
  })

  it('masks a password, key or token in a server’s command line or address in the import list', async () => {
    const home = temp('kothar-mcp-masked-')
    writeFileSync(
      join(home, '.claude.json'),
      JSON.stringify({ mcpServers: { pg: { command: 'pg-mcp', args: ['postgres://me:hunter2@localhost/db'] }, api: { url: 'https://mcp.example.com/sse?api_key=abc123' } } }),
    )
    const listed = await page(home, []).tab.view('import')
    expect(listed).not.toContain('hunter2')
    expect(listed).not.toContain('abc123')
    expect(listed).toContain('postgres://me:•••@localhost/db')
    expect(listed).toContain('api_key=•••')
  })

  it('masks a header’s token in the import list, and the imported server keeps its real values', async () => {
    const home = temp('kothar-mcp-header-')
    const args = ['mcp-remote', 'https://x.dev/mcp', '--header', 'Authorization: Bearer abc123def456']
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { remote: { command: 'npx', args } } }))
    const p = page(home, [])
    const listed = await p.tab.view('import')
    expect(listed).not.toContain('abc123def456')
    expect(listed).toContain('Authorization: Bearer •••')
    await p.tab.act('import', 'importRun')
    expect(p.store.servers()[0]).toMatchObject({ command: 'npx', args })
  })

  it('masks a token inside a whole-command argument (sh -c "…") in the import list, and keeps the real one', async () => {
    const home = temp('kothar-mcp-shell-')
    const args = ['-c', 'npx mcp-remote https://x.dev --header "Authorization: Bearer abc123def456"']
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { remote: { command: 'sh', args } } }))
    const p = page(home, [])
    const listed = await p.tab.view('import')
    expect(listed).not.toContain('abc123def456')
    await p.tab.act('import', 'importRun')
    expect(p.store.servers()[0]).toMatchObject({ command: 'sh', args })
  })

  it('says so when no app has any server', async () => {
    const p = page(temp('kothar-mcp-empty-'), [])
    expect(p.tab.offer()).toBeUndefined()
    expect(await p.tab.view('add-own')).toContain('Import from other apps…')
    await p.tab.act('add-own', 'importOpen')
    expect(await p.tab.view('add-own')).toContain('No MCP servers found in Claude Desktop, Claude Code or Cursor.')
  })

  it('shows the offer in one line above the list, whose Import opens Add your own server on the import list, until dismissed', async () => {
    const { home, project } = fixtures()
    const p = page(home, [project])
    const context = { host: p.deps.host, values: {} } as ExtensionContext
    const section = marketSection(() => p.deps)
    expect(section.add).toMatchObject({ label: 'Add your own server', item: 'add-own' })
    expect(section.offer!(context)).toEqual({ text: '5 servers to import from Claude Desktop and Claude Code', action: 'Import' })
    expect(JSON.stringify(await section.render('add-own', context))).toContain('Import 5 servers')
    expect(JSON.stringify(await section.render('import', context))).toContain('Import 5 servers')
    // Importing from this pane leaves the Add your own pane as it was, with the new servers' cards under it.
    await section.onAction!({ name: 'importRun' }, 'import', context)
    expect(p.store.servers()).toHaveLength(5)
    const own = JSON.stringify(await section.render('add-own', context))
    expect(own).toContain('Import from other apps…')
    expect(own).not.toContain('Leave out')
    expect(section.offer!(context)).toBeUndefined()
    await section.onAction!({ name: 'importDismiss' }, 'import', context)
    expect(section.items([], context).some((item) => item.id === 'add-own')).toBe(false)
    expect(JSON.stringify(await section.render('add-own', context))).toContain('Import from other apps…')
  })
})

test('the projects Cursor opened: local folders only, newest first, one row per folder', () => {
  const home = mkdtempSync(join(tmpdir(), 'kothar-cursor-'))
  try {
    const storage = join(home, 'Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage')
    const write = (dir: string, folder: unknown, at: number) => {
      mkdirSync(join(storage, dir), { recursive: true })
      writeFileSync(join(storage, dir, 'workspace.json'), JSON.stringify({ folder }))
      utimesSync(join(storage, dir), at, at)
    }
    write('old', 'file:///Users/me/dev/landing', 1_000)
    write('new', 'file:///Users/me/dev/web%20app', 3_000)
    write('again', 'file:///Users/me/dev/landing', 2_000)
    write('remote', 'vscode-remote://ssh-remote+box/srv/app', 4_000)
    write('broken', 42, 5_000)
    expect(cursorFolders(home)).toEqual([
      { path: '/Users/me/dev/web app', at: new Date(3_000_000).toISOString() },
      { path: '/Users/me/dev/landing', at: new Date(2_000_000).toISOString() },
    ])
    expect(cursorFolders(join(home, 'nobody'))).toEqual([])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
