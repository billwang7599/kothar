// Import from apps the user already uses: the MCP servers set up in Claude Desktop, Claude Code and Cursor, found
// read-only and offered once. Importing is a copy the user chooses: Kothar never writes to these files, and never reads
// them at session start (sessions start clean), only when the Tools tab or the Settings page is drawn.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fromObject, type Draft } from './paste.ts'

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
  const cursor = join(home, '.cursor', 'mcp.json')
  const cursorJson = readJson(cursor)
  found.push(...serversIn(isRecord(cursorJson) ? cursorJson.mcpServers : undefined, 'Cursor', cursor))
  for (const folder of [...new Set(folders)]) {
    const project = join(folder, '.mcp.json')
    const projectJson = readJson(project)
    found.push(...serversIn(isRecord(projectJson) ? projectJson.mcpServers : undefined, 'Claude Code', project))
    const cursorProject = join(folder, '.cursor', 'mcp.json')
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
