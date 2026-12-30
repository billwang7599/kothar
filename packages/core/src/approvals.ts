import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionUse } from '@kothar/extension-api'
import { isUnread, readSavedJson, saveJson, setAside } from './damaged-file.ts'
import { type CommunityInstall, communityDir } from './installed-items.ts'
import { EXTENSION_MAIN, sha256 } from './market-release.ts'
import { allowedBy, asksBeyond } from './extension-asks.ts'
import { type ConfirmedUpdate, isRecord } from './shared.ts'
import { messageOf } from './util.ts'

// What the user turned on, per community extension: the exact files (by sha256) of the version they reviewed. Kothar
// imports an extension only while its files on disk match this, so an update, a reinstall with other files or an edit
// by hand stays off until the user turns it on again. The one exception is an update the user confirmed, installed
// exactly as they were shown it (coversUpdate). Plain JSON in the garage, beside the extensions it describes.
export type Approval = {
  version: string
  sha256: Record<string, string>
  uses: ExtensionUse[]
  // The version turned on keeps running while it's on (ExtensionManifest.background); an update that starts asking for
  // it shows the tag as new when it's turned on again. Absent in approvals kept before Kothar knew the field.
  background?: true
  approvedAt: string
  source: 'marketplace' | 'local' | 'legacy'
  repo?: string
  tag?: string
  path?: string
  // Approved by the Kothar that first kept approvals, because the extension was already on.
  carriedOver?: true
  // These files never finished starting, and Kothar froze (extension-starting.ts). Turning the extension on again, or
  // uninstalling it, replaces or removes the entry, and this with it. An older Kothar skips the field.
  froze?: true
  // The version before an update that hasn't run yet, to go back to if it can't (kept-version.ts).
  previous?: Approval
}

// Every install, update, approval and removal, one JSON object a line, oldest first: what ran when, for the user to read.
export type HistoryEntry = {
  at: string
  id: string
  event: 'installed' | 'updated' | 'approved' | 'held' | 'undone' | 'uninstalled'
  version?: string
  sha256?: Record<string, string>
  uses?: ExtensionUse[]
  background?: true
  repo?: string
  tag?: string
  path?: string
  reason?: string
}

const APPROVALS = 'approvals.json'
const HISTORY = 'history.jsonl'
const FILES = ['manifest.json', EXTENSION_MAIN]

export const approvalsFile = (garage: string) => join(communityDir(garage), APPROVALS)
export const historyFile = (garage: string) => join(communityDir(garage), HISTORY)

const isText = (value: unknown) => typeof value === 'string'

// An entry with everything a review needs. One that isn't whole approves nothing: what it lacks is never guessed.
const isApproval = (value: unknown): value is Approval =>
  isRecord(value) &&
  isText(value.version) &&
  isText(value.approvedAt) &&
  isText(value.source) &&
  isRecord(value.sha256) &&
  FILES.every((name) => isText((value.sha256 as Record<string, unknown>)[name])) &&
  Array.isArray(value.uses) &&
  value.uses.every(isText) &&
  [value.repo, value.tag, value.path].every((text) => text === undefined || isText(text))

/**
 * What the user turned on. undefined only when no Kothar has kept approvals in this garage yet, as approvalsFor then
 * approves whatever is on. A list that was damaged (it's moved aside) or can't be read just now (it's left alone)
 * approves nothing instead, on this start and every later one.
 */
export function readApprovals(garage: string): Record<string, Approval> | undefined {
  const file = approvalsFile(garage)
  const saved = readSavedJson(file, (value) => (isRecord(value) ? value : undefined))
  if (saved.is === 'missing') return keptBefore(garage) ? {} : undefined
  if (saved.is !== 'read') return {}
  const entries = Object.entries(saved.value)
  const whole = Object.fromEntries(entries.filter((entry): entry is [string, Approval] => isApproval(entry[1])))
  if (Object.keys(whole).length < entries.length && setAside(file)) {
    try {
      saveJson(file, whole)
    } catch (error) {
      // A full disk: this run has the whole entries, and a later one finds the old file aside and approves nothing.
      console.error(`Couldn't save the list of extensions you turned on: ${messageOf(error)}`)
    }
  }
  return whole
}

// Whether a list was kept here before, though it's missing now: a damaged one stands beside where it was, or its name is
// still there (a link to a disk that's gone). The old file is the record itself, not a note of it, so there's no moment
// between the two when Kothar could die and take the next start for a first one.
const keptBefore = (garage: string) => anyName(garage, (name) => name === APPROVALS || isDamagedList(name))

const isDamagedList = (name: string) => name.startsWith(`${APPROVALS}.damaged-`)

function anyName(garage: string, is: (name: string) => boolean): boolean {
  try {
    return readdirSync(communityDir(garage)).some(is)
  } catch (error) {
    // Only a folder that isn't there holds no old list; one that can't be listed might.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** Whether the list is there but can't be read just now: what's in it may be whole, so nobody's choice is changed. */
export const approvalsUnread = (garage: string) => isUnread(approvalsFile(garage))

function writeApprovals(garage: string, approvals: Record<string, Approval>) {
  mkdirSync(communityDir(garage), { recursive: true })
  saveJson(approvalsFile(garage), approvals)
}

// now is the core's clock (openCore's now), passed in so tests can fix the time.
export function logHistory(garage: string, now: () => Date, entry: Omit<HistoryEntry, 'at'> & { at?: string }) {
  try {
    mkdirSync(communityDir(garage), { recursive: true })
    appendFileSync(historyFile(garage), `${JSON.stringify({ at: now().toISOString(), ...entry })}\n`)
  } catch (error) {
    console.error(`Couldn't add to the community extension history: ${messageOf(error)}`)
  }
}

// The sha256 of each of the extension's files as they are on disk now.
export function filesOf(dir: string): Record<string, string> {
  return Object.fromEntries(
    FILES.map((name) => {
      try {
        return [name, sha256(readFileSync(join(dir, name)))]
      } catch {
        return [name, 'missing']
      }
    }),
  )
}

export const sameFiles = (a: Record<string, string>, b: Record<string, string>) => FILES.every((name) => a[name] === b[name])

// Why the files on disk aren't the ones the user turned on, or undefined when they are.
export function reviewOf(garage: string, approval: Approval | undefined, install: CommunityInstall): string | undefined {
  if (!approval) return anyName(garage, isDamagedList) ? 'the list of extensions you turned on was damaged' : 'it was never turned on in this Kothar'
  if (sameFiles(approval.sha256, filesOf(install.dir))) return undefined
  const { version } = install.manifest
  if (approval.version !== version) return `it changed from ${approval.version}, which you turned on, to ${version}`
  return `its files changed since you turned on ${version}`
}

/** Whether this version is known to have frozen Kothar as it started since the user last turned it on. */
export const frozeBefore = (approval: Approval | undefined, version: string) => approval?.froze === true && approval.version === version

/** Keeps that these extensions froze Kothar as they started, for every later start to say. */
export function recordFroze(garage: string, ids: readonly string[]) {
  const approvals = readApprovals(garage) ?? {}
  const news = ids.filter((id) => approvals[id] && !approvals[id].froze)
  if (!news.length || approvalsUnread(garage)) return
  try {
    writeApprovals(garage, { ...approvals, ...Object.fromEntries(news.map((id) => [id, { ...approvals[id]!, froze: true as const }])) })
  } catch (error) {
    // A full disk: this run still says why they're off.
    console.error(`Couldn't save why an extension is off: ${messageOf(error)}`)
  }
}

const aboutOf = ({ manifest, item }: CommunityInstall) => ({
  version: manifest.version,
  uses: manifest.uses,
  ...(manifest.background === true && { background: true as const }),
  source: item.source,
  ...(item.repo && { repo: item.repo }),
  ...(item.tag && { tag: item.tag }),
  ...(item.path && { path: item.path }),
})

/**
 * Whether the user's yes to an update covers what's now on disk, so the extension may stay on: it's the very release and
 * code they were shown, from the repo of the version they turned on, asking for nothing beyond what they approved then
 * or saw as new in the confirmation. Read from the files installed, never from what the window says arrived. Anything
 * missing or different is a no, and it waits to be turned on again.
 */
export function coversUpdate(approval: Approval | undefined, confirmed: ConfirmedUpdate | undefined, { manifest, item, dir }: CommunityInstall): boolean {
  if (!approval || !confirmed) return false
  const { tag, version, main, added, background } = confirmed
  const more = asksBeyond(manifest, approval)
  return (
    item.source === 'marketplace' &&
    item.repo === approval.repo &&
    item.tag === tag &&
    manifest.version === version &&
    filesOf(dir)[EXTENSION_MAIN] === main &&
    more.added.every(allowedBy(added)) &&
    (!more.background || background === true)
  )
}

// Records that the user turned on the extension as its files are now. reason: how, when it wasn't its switch. previous:
// what's on now, for an update to go back to.
export function approve(
  garage: string,
  now: () => Date,
  install: CommunityInstall,
  { reason, previous }: { reason?: 'already on' | 'confirmed with its update'; previous?: Approval } = {},
): Approval {
  const approval: Approval = {
    ...aboutOf(install),
    sha256: filesOf(install.dir),
    approvedAt: now().toISOString(),
    ...(reason === 'already on' && { carriedOver: true as const }),
    ...(previous && { previous }),
  }
  const others = readApprovals(garage)
  if (approvalsUnread(garage)) {
    throw new Error(`Kothar can't read its list of the extensions you turned on just now, so it couldn't turn on ${install.manifest.name}. Try again, or restart Kothar.`)
  }
  writeApprovals(garage, { ...others, [install.manifest.id]: approval })
  logHistory(garage, now, { id: install.manifest.id, event: 'approved', ...aboutOf(install), sha256: approval.sha256, ...(reason && { reason }) })
  return approval
}

export function forget(garage: string, id: string) {
  const approvals = readApprovals(garage)
  if (!approvals?.[id]) return
  const { [id]: _, ...rest } = approvals
  writeApprovals(garage, rest)
}

/** An updated extension runs: the version before it isn't kept any more. Returns its approval as it is now. */
export function forgetPrevious(garage: string, id: string): Approval | undefined {
  const approvals = readApprovals(garage)
  if (!approvals?.[id]?.previous) return approvals?.[id]
  const { previous: _, ...approval } = approvals[id]
  writeApprovals(garage, { ...approvals, [id]: approval })
  return approval
}

/** An updated extension can't run: what the user turned on is the version before it again. */
export function approvePrevious(garage: string, id: string): Approval | undefined {
  const approvals = readApprovals(garage)
  const previous = approvals?.[id]?.previous
  if (!approvals || !isApproval(previous)) return undefined
  writeApprovals(garage, { ...approvals, [id]: previous })
  return previous
}

export function logInstall(garage: string, now: () => Date, install: CommunityInstall, updated: boolean) {
  logHistory(garage, now, { id: install.manifest.id, event: updated ? 'updated' : 'installed', ...aboutOf(install), sha256: filesOf(install.dir) })
}

// The approval for each extension that's on, starting approvals in a garage that has none: an extension the user had
// already turned on is approved as it is, once, so updating Kothar doesn't turn everything off. switchedOn is the
// extension's own switch, whatever the Community extensions switch says: one that's on while that switch is off is
// still the user's choice, and would otherwise be held the day they turn community extensions on again.
export function approvalsFor(garage: string, now: () => Date, installs: CommunityInstall[], switchedOn: (id: string) => boolean) {
  const kept = readApprovals(garage)
  if (kept) return kept
  const approvals: Record<string, Approval> = {}
  for (const install of installs) {
    if (switchedOn(install.manifest.id)) approvals[install.manifest.id] = approve(garage, now, install, { reason: 'already on' })
  }
  if (!Object.keys(approvals).length && installs.length) writeApprovals(garage, {})
  return readApprovals(garage) ?? approvals
}
