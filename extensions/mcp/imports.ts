// Import from apps the user already uses: the MCP servers set up in Claude Desktop, Claude Code and Cursor, found
// read-only and offered once. Importing is a copy the user chooses: Kothar never writes to these files, and never reads
// them at session start (sessions start clean), only when the Tools tab or the Settings page is drawn.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SetupFound, SetupImportResult, SetupImportServer } from '@kothar/extension-api'
import { fromObject, serverFromDraft, type Draft } from './paste.ts'
import { sameServer } from './settings-view.ts'
import type { Store } from './store.ts'

export type Found = {
  // Stable within one scan: app, file and name.
  key: string
  app: 'Claude Desktop' | 'Claude Code' | 'Cursor'
  file: string
  draft: Draft
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

// A file's JSON, or nothing when it's missing or doesn't read.
const readJson = (file: string): unknown => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  } catch {
    return undefined
  }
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

/** What Cursor has set up in this home folder, for Import from your setup. */
export function cursorSetup(home: string): SetupFound | undefined {
  if (!existsSync(join(home, '.cursor'))) return undefined
  const file = join(home, CURSOR_MCP_FILE)
  const json = readJson(file)
  return { source: 'Cursor', mcpServers: serversIn(isRecord(json) ? json.mcpServers : undefined, 'Cursor', file).map(setupServerOf), projectServers: CURSOR_MCP_FILE }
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
    const made = serverFromDraft(draft, store.servers().map((s) => s.id), now)
    made.server.enabled = true
    if (one.app) made.server.publisher = one.app
    store.put(made.server)
    if (made.secrets.env || made.secrets.headers) store.setSecrets(made.server.id, made.secrets)
    done.push(made.unset.length ? `Added ${made.server.name}: set ${made.unset.join(', ')} in Settings → MCP servers` : `Added ${made.server.name}`)
  }
  return { done, skipped }
}
