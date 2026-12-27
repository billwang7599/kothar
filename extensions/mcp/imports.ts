// Import from apps the user already uses: the MCP servers set up in Claude Desktop, Claude Code and Cursor, found
// read-only and offered once. Importing is a copy the user chooses: Kothar never writes to these files, and never reads
// them at session start (sessions start clean), only when the Tools tab or the Settings page is drawn.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SetupFound, SetupImportResult, SetupImportServer } from '@kothar/extension-api'
import { addDraft, sameServer } from './add-servers.ts'
import { fromObject, type Draft } from './paste.ts'
import type { ServerConfig, Store } from './store.ts'
import { isRecord, readJson } from './util.ts'

export type Found = {
  // Stable within one scan: app, file and name.
  key: string
  app: 'Claude Desktop' | 'Claude Code' | 'Cursor'
  file: string
  draft: Draft
}

// The servers in an mcpServers map; one that isn't a server (no command, no url) is skipped.
function serversIn(map: unknown, app: Found['app'], file: string): Found[] {
  if (!isRecord(map)) return []
  return Object.entries(map).flatMap(([name, value]) => {
    if (!isRecord(value) || value.disabled === true) return []
    try {
      return [{ key: `${app}\u0000${file}\u0000${name}`, app, file, draft: fromObject(name, value) }]
    } catch {
      return []
    }
  })
}

// Every server the three apps have, for this home folder and the spaces' folders. The same server set up in two places
// (same address, or same command and arguments) is listed once, from the first.
export function findImports(home: string, folders: string[]): Found[] {
  const found: Found[] = []
  const desktop = join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  const desktopJson = readJson(desktop)
  found.push(...serversIn(isRecord(desktopJson) ? desktopJson.mcpServers : undefined, 'Claude Desktop', desktop))
  const code = join(home, '.claude.json')
  const codeJson = readJson(code)
  if (isRecord(codeJson)) {
    found.push(...serversIn(codeJson.mcpServers, 'Claude Code', code))
    if (isRecord(codeJson.projects)) for (const project of Object.values(codeJson.projects)) if (isRecord(project)) found.push(...serversIn(project.mcpServers, 'Claude Code', code))
  }
  const cursor = join(home, CURSOR_MCP_FILE)
  const cursorJson = readJson(cursor)
  found.push(...serversIn(isRecord(cursorJson) ? cursorJson.mcpServers : undefined, 'Cursor', cursor))
  for (const folder of [...new Set(folders)]) {
    const project = join(folder, '.mcp.json')
    const projectJson = readJson(project)
    found.push(...serversIn(isRecord(projectJson) ? projectJson.mcpServers : undefined, 'Claude Code', project))
    const cursorProject = join(folder, CURSOR_MCP_FILE)
    const cursorProjectJson = readJson(cursorProject)
    found.push(...serversIn(isRecord(cursorProjectJson) ? cursorProjectJson.mcpServers : undefined, 'Cursor', cursorProject))
  }
  const seen = new Set<string>()
  return found.filter((one) => {
    const same = one.draft.url ? `url ${one.draft.url.replace(/\/$/, '')}` : `run ${[one.draft.command, ...(one.draft.args ?? [])].join('\u0000')}`
    if (seen.has(same)) return false
    seen.add(same)
    return true
  })
}

// Cursor: not one of Kothar's engines, so Import from your setup learns its servers here (Extension.findSetup). Its own
// servers are in ~/.cursor/mcp.json; a project may keep more in .cursor/mcp.json, read only on Import, for the folders
// the user picked and only if they ticked it. Nothing at all when ~/.cursor doesn't exist (no Cursor here).
export const CURSOR_MCP_FILE = join('.cursor', 'mcp.json')

/** A found server as Import from your setup hands it on. */
export const setupServerOf = (one: Found): SetupImportServer => ({
  name: one.draft.name,
  file: one.file,
  app: one.app,
  transport: one.draft.transport,
  ...(one.draft.command !== undefined && { command: one.draft.command, args: one.draft.args ?? [] }),
  ...(one.draft.url !== undefined && { url: one.draft.url }),
  ...(Object.keys(one.draft.env).length && { env: one.draft.env }),
  ...(Object.keys(one.draft.headers).length && { headers: one.draft.headers }),
})

/** What Cursor has set up in this home folder, for Import from your setup: its servers and the projects it opened. */
export function cursorSetup(home: string): SetupFound | undefined {
  if (!existsSync(join(home, '.cursor'))) return undefined
  const file = join(home, CURSOR_MCP_FILE)
  const json = readJson(file)
  const folders = cursorFolders(home)
  return {
    source: 'Cursor',
    mcpServers: serversIn(isRecord(json) ? json.mcpServers : undefined, 'Cursor', file).map(setupServerOf),
    projectServers: CURSOR_MCP_FILE,
    ...(folders.length && { folders }),
  }
}

// Where Cursor keeps a folder per window it opened, each with a workspace.json naming the project (as VS Code does):
// in Application Support on a Mac, ~/.config elsewhere. Not a folder macOS guards.
const CURSOR_WORKSPACES = [join('Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage'), join('.config', 'Cursor', 'User', 'workspaceStorage')]
// More than anyone opened lately; the newest are kept.
const MAX_CURSOR_WORKSPACES = 200

/**
 * The project folders Cursor opened, newest first, each when it was last used (its workspace folder's last change).
 * Only local folders (file:// URIs), not remote ones; only workspace.json is read, never Cursor's state database.
 */
export function cursorFolders(home: string): { path: string; at: string }[] {
  const found = new Map<string, number>()
  for (const root of CURSOR_WORKSPACES.map((dir) => join(home, dir))) {
    let names: string[]
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    const dirs = names
      .map((name) => ({ dir: join(root, name), at: changedAt(join(root, name)) }))
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_CURSOR_WORKSPACES)
    for (const { dir, at } of dirs) {
      const saved = readJson(join(dir, 'workspace.json'))
      const uri = isRecord(saved) && typeof saved.folder === 'string' ? saved.folder : undefined
      if (!uri?.startsWith('file://')) continue
      let path: string
      try {
        path = fileURLToPath(uri)
      } catch {
        continue
      }
      if ((found.get(path) ?? 0) < at) found.set(path, at)
    }
  }
  return [...found].sort((a, b) => b[1] - a[1]).map(([path, at]) => ({ path, at: new Date(at).toISOString() }))
}

const changedAt = (path: string) => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}

/** The servers these project folders keep for Cursor, read when the user imports them. */
export function cursorProjectServers(folders: string[]): SetupImportServer[] {
  return [...new Set(folders)].flatMap((folder) => {
    const file = join(folder, CURSOR_MCP_FILE)
    const json = readJson(file)
    return serversIn(isRecord(json) ? json.mcpServers : undefined, 'Cursor', file).map(setupServerOf)
  })
}

// "Claude Desktop, Cursor": the apps some servers came from, in a fixed order.
export const appsOf = (found: Pick<Found, 'app'>[]) =>
  (['Claude Desktop', 'Claude Code', 'Cursor'] as const).filter((app) => found.some((one) => one.app === app)).join(', ')

// Whether a found server is ticked in the import list: as the user left it, else unless they have it already.
export const ticked = (one: Found, servers: ServerConfig[], picked: Record<string, boolean>) =>
  picked[one.key] ?? !servers.some((server) => sameServer(one.draft, server))

// Whether the user said "Don't ask again", kept in the extension's own folder.
export function openImportChoice(dir: () => string | undefined) {
  const file = () => {
    const at = dir()
    return at && join(at, 'import.json')
  }
  return {
    dismissed() {
      const at = file()
      const saved = at ? readJson(at) : undefined
      return isRecord(saved) && saved.dismissed === true
    },
    dismiss() {
      const at = file()
      if (!at) return
      mkdirSync(join(at, '..'), { recursive: true })
      writeFileSync(at, `${JSON.stringify({ dismissed: true })}\n`)
    },
  }
}

// Import from your setup (Extension.importSetup): the servers the user ticked, added and turned on. Whether each is
// on in every space stays the user's Settings choice (a new server's default). Keys go to the secrets file as the
// paste box puts them; one taken from the user's shell, or left as a placeholder, is left unset and named, so the
// server's row asks for it. A server the user already has is left out.
export function importSetupServers(store: Store, servers: SetupImportServer[], now: Date): SetupImportResult {
  const done: string[] = []
  const skipped: string[] = []
  for (const one of servers) {
    const draft: Draft = {
      name: one.name,
      transport: one.transport,
      ...(one.command !== undefined && { command: one.command, args: one.args ?? [] }),
      ...(one.url !== undefined && { url: one.url }),
      env: one.env ?? {},
      headers: one.headers ?? {},
    }
    const dup = store.servers().find((server) => sameServer(draft, server))
    if (dup) {
      skipped.push(`${one.name}: you already have it as ${dup.name}`)
      continue
    }
    const made = addDraft(store, draft, now, { enabled: true, ...(one.app && { publisher: one.app }) })
    done.push(made.unset.length ? `Added ${made.server.name}: set ${made.unset.join(', ')} in Settings → MCP servers` : `Added ${made.server.name}`)
  }
  return { done, skipped }
}
