// Bring what your old agent knows (Import from your setup): reads the answer the user pasted back from their old agent
// (CARRYOVER_PROMPT in shared.ts) by its fixed headings, with no model call. Lines that look like keys or tokens are
// dropped and counted. Project folders are kept only when they exist (checked after the user pastes, never before).
// Permissions are only read out to show; nothing here or in Import ever applies them.
import { homedir } from 'node:os'
import { isAbsolute, join, normalize } from 'node:path'
import { statSync } from 'node:fs'
import type { CarryOver, CarryOverPick } from './shared.ts'

type Section = 'about' | 'rules' | 'permissions' | 'projects'

const SECTIONS: Record<string, Section> = {
  'about me': 'about',
  about: 'about',
  rules: 'rules',
  preferences: 'rules',
  'rules and preferences': 'rules',
  permissions: 'permissions',
  projects: 'projects',
}

// Longest answer read, and longest line kept: a pasted answer, not a dump of a whole chat.
const MAX_TEXT = 200_000
const MAX_ITEM = 1_000
const MAX_ITEMS = 200

// What looks like a key, token or password: well-known key shapes, a private key, a JWT, a Bearer value, or a
// key/token/secret/password named with a value next to it.
const SECRET_PATTERNS = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/,
  /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\b(?:api[_ -]?key|access[_ -]?key|secret|token|password|passwd|pwd)\b["']?\s*[:=]\s*["']?[^\s"'<>]{6,}/i,
]
export const looksSecret = (line: string) => SECRET_PATTERNS.some((pattern) => pattern.test(line))

const NONE = /^(?:none|n\/a|nothing|-+)\.?$/i
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const BULLET = /^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/
const FENCE = /^\s*(```|~~~)/

/** A heading's words, plain: no bold, colons, numbering or case. */
const headingKey = (text: string) =>
  text
    .replace(/[*_`]/g, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/[:.]+$/, '')
    .trim()
    .toLowerCase()

/** One item as written: no bold or code marks around it, one line, at most MAX_ITEM characters. */
const clean = (text: string) => {
  let item = text.replace(/\s+/g, ' ').trim()
  if (/^\*\*[^*]+\*\*$/.test(item) || /^`[^`]+`$/.test(item)) item = item.slice(item.startsWith('**') ? 2 : 1, item.startsWith('**') ? -2 : -1)
  return item.slice(0, MAX_ITEM)
}

/** The app's name from "# From: Claude Code": one short line. */
const appName = (text: string) => clean(text.replace(/[<>#*_`]/g, '')).slice(0, 60) || undefined

export type ParseDeps = {
  /** The home folder, for paths written with ~. */
  home?: string
  /** Whether a path is a folder that exists. */
  isFolder?: (path: string) => boolean
}

const folderExists = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** An old agent's answer read by its headings: what goes where, with secrets dropped and missing folders set apart. */
export function parseCarryover(raw: string, deps: ParseDeps = {}): CarryOver {
  const home = deps.home ?? homedir()
  const isFolder = deps.isFolder ?? folderExists
  const lines = String(raw ?? '')
    .slice(0, MAX_TEXT)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !FENCE.test(line))
  const found: Record<Section, string[]> = { about: [], rules: [], permissions: [], projects: [] }
  let from: string | undefined
  let section: Section | undefined
  let sawSection = false
  let secrets = 0
  for (const line of lines) {
    const heading = HEADING.exec(line)
    if (heading) {
      const key = headingKey(heading[2]!)
      const fromMatch = /^from\s*:?\s*(.*)$/.exec(key)
      if (fromMatch) {
        from = appName(heading[2]!.replace(/^[*_\s]*from\s*:?\s*/i, ''))
        section = undefined
      } else {
        section = SECTIONS[key]
        sawSection ||= !!section
      }
      continue
    }
    if (!section) continue
    const bullet = BULLET.exec(line)
    // In Projects, a bare path counts as an item too; elsewhere only bullets do, so prose around the lists is skipped.
    const text = bullet ? bullet[1]! : section === 'projects' && /^\s*[`"']?[~/]/.test(line) ? line : undefined
    if (text === undefined) continue
    const item = clean(text)
    if (!item || NONE.test(item)) continue
    if (looksSecret(item)) {
      secrets++
      continue
    }
    if (!found[section].includes(item) && found[section].length < MAX_ITEMS) found[section].push(item)
  }

  if (!sawSection) {
    const kept: string[] = []
    for (const line of lines) {
      if (looksSecret(line)) secrets++
      else kept.push(line)
    }
    const unparsed = kept.join('\n').trim()
    return { from, about: [], rules: [], permissions: [], projects: [], missing: [], secrets, ...(unparsed && { unparsed }) }
  }

  const projects: string[] = []
  const missing: string[] = []
  for (const item of found.projects) {
    const path = folderPath(item, home)
    if (!path) missing.push(item)
    else if (isFolder(path)) {
      if (!projects.includes(path)) projects.push(path)
    } else if (!missing.includes(path)) missing.push(path)
  }
  return { ...(from && { from }), about: found.about, rules: found.rules, permissions: found.permissions, projects, missing, secrets }
}

/** A project line as a full path: its first path-like word, ~ expanded, without quotes or a trailing note. */
function folderPath(item: string, home: string) {
  // "/code/shop (the web store)" or "`~/code/api` — Go service": the path, before any note.
  let path = item
    .split(/\s+(?:[-–—(]|:\s)/)[0]!
    .replace(/[`"']/g, '')
    .trim()
    .replace(/[),.;:]+$/, '')
  if (!path.startsWith('/') && path !== '~' && !path.startsWith('~/')) return undefined
  if (path === '~' || path.startsWith('~/')) path = join(home, path.slice(1))
  if (!isAbsolute(path)) return undefined
  path = normalize(path)
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

/**
 * A client's pick, checked again: strings only, one line each, and lines that look like secrets dropped once more,
 * since the pick came over the wire. Never anything about permissions.
 */
export function checkCarryoverPick(raw: unknown): CarryOverPick | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>
  const lines = (list: unknown) =>
    (Array.isArray(list) ? list : [])
      .filter((item): item is string => typeof item === 'string')
      .map(clean)
      .filter((item) => item && !looksSecret(item))
      .slice(0, MAX_ITEMS)
  const text =
    typeof value.text === 'string'
      ? value.text
          .slice(0, MAX_TEXT)
          .split('\n')
          .filter((line) => !looksSecret(line))
          .join('\n')
          .trim()
      : ''
  const pick: CarryOverPick = {
    ...(typeof value.from === 'string' && appName(value.from) && { from: appName(value.from) }),
    about: lines(value.about),
    rules: lines(value.rules),
    ...(text && { text }),
  }
  return pick.about.length || pick.rules.length || pick.text ? pick : undefined
}
