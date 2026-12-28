// What reading each community extension's main.mjs found (main-scan.ts), kept for the next start: reading the official
// ones' unchanged code again took over a second of every start. An answer is for one file's exact contents (sha256) and
// one Kothar version, so a changed file, or a newer Kothar that looks for more, is always read again. A missing or
// damaged file only means reading them all again.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionUse } from '@kothar/extension-api'
import { communityDir } from './installed-items.ts'
import { hostUsesOf, nodeUsesOf } from './main-scan.ts'
import { writeFileAtomic } from './safe-save.ts'
import { isExtensionUse, isRecord } from './shared.ts'

type Scan = { node: ExtensionUse[]; host: ExtensionUse[] }

export const scansFile = (garage: string) => join(communityDir(garage), 'scans.json')

const isUses = (value: unknown): value is ExtensionUse[] => Array.isArray(value) && value.every(isExtensionUse)
const isScan = (value: unknown): value is Scan => isRecord(value) && isUses(value.node) && isUses(value.host)

/** version: Kothar's; without one, nothing is kept. */
export function openScanCache(garage: string, version: string | undefined) {
  const file = scansFile(garage)
  const saved = version === undefined ? {} : readScans(file, version)
  // Only what this start asked for, so files that are gone or changed leave nothing behind.
  const used: Record<string, Scan> = {}
  return {
    /** The uses main.mjs needs for what it does through Node (node) and the host (host). hash: the sha256 of source. */
    usesIn(source: string, hash: string): Scan {
      const known = Object.hasOwn(saved, hash) ? saved[hash] : undefined
      return (used[hash] = isScan(known) ? known : { node: nodeUsesOf(source), host: hostUsesOf(source) })
    },
    /** Writes what changed, and nothing when nothing did. */
    save() {
      const same = Object.keys(saved).length === Object.keys(used).length && Object.entries(used).every(([hash, scan]) => saved[hash] === scan)
      if (version === undefined || same) return
      try {
        writeFileAtomic(file, JSON.stringify({ version, files: used }) + '\n')
      } catch {
        // No room, or a read-only folder: they're read again at the next start.
      }
    },
  }
}

function readScans(file: string, version: string): Record<string, unknown> {
  try {
    const kept: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isRecord(kept) && kept.version === version && isRecord(kept.files) ? kept.files : {}
  } catch {
    return {}
  }
}
