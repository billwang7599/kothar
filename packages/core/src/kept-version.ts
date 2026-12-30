// The version of a community extension from before an update, kept until the new one runs. An update approves the new
// files and moves the old folder aside (installed-items.ts writeItem); the approval holds the old one (Approval.previous)
// so both can be put back when the new version won't start, now or at the next start of Kothar.
import { randomBytes } from 'node:crypto'
import { renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { type Approval, approvalsUnread, approvePrevious, filesOf, forgetPrevious, logHistory, readApprovals, sameFiles } from './approvals.ts'
import { asideCopies, communityDir, finishInterruptedInstalls } from './installed-items.ts'
import { messageOf } from './util.ts'

const asideWith = (garage: string, id: string, sha256: Record<string, string>) =>
  asideCopies(communityDir(garage), id).find((path) => sameFiles(filesOf(path), sha256))

/** Deletes the copies an update moved aside: nothing needs them any more. One that won't go is left for the next start. */
export function dropOldVersions(garage: string, id: string) {
  for (const path of asideCopies(communityDir(garage), id)) {
    try {
      rmSync(path, { recursive: true, force: true })
    } catch (error) {
      console.error(`Couldn't remove the old copy at ${path}: ${messageOf(error)}`)
    }
  }
}

/** The updated version runs: the one before it goes. */
export function updateDone(garage: string, id: string): Approval | undefined {
  // Another update came meanwhile, and waits for its turn: the copy moved aside is this one's, for it to fall back on.
  if (sameFiles(filesOf(join(communityDir(garage), id)), readApprovals(garage)?.[id]?.sha256 ?? {})) dropOldVersions(garage, id)
  return forgetPrevious(garage, id)
}

/**
 * The updated version can't run, for the reason given: its files and approval become the previous version's again.
 * Returns that approval; undefined when there's no previous version to go back to. Throws when its files can't be moved.
 */
export function undoUpdate(garage: string, now: () => Date, id: string, reason: string): Approval | undefined {
  const approval = readApprovals(garage)?.[id]
  const aside = approval?.previous && asideWith(garage, id, approval.previous.sha256)
  if (!approval || !aside) return undefined
  putBack(garage, id, aside)
  logHistory(garage, now, { id, event: 'undone', version: approval.version, reason })
  const before = approvePrevious(garage, id)
  dropOldVersions(garage, id)
  return before
}

function putBack(garage: string, id: string, aside: string) {
  const dir = join(communityDir(garage), id)
  const failed = `${dir}.${randomBytes(4).toString('hex')}.tmp`
  renameSync(dir, failed)
  try {
    renameSync(aside, dir)
  } catch (error) {
    renameSync(failed, dir)
    throw error
  }
  // Left over, it goes at the next start.
  rmSync(failed, { recursive: true, force: true })
}

/**
 * As Kothar starts, before anything reads what's installed: finishes installs that were cut off, and leaves an updated
 * extension in a state that runs. Files that aren't the ones the user turned on, beside a copy that is, are an update
 * Kothar never got to approve: the copy goes back. A version from before an update that hasn't run yet stays.
 */
export function finishUpdates(garage: string) {
  const approvals = readApprovals(garage) ?? {}
  const unread = approvalsUnread(garage)
  finishInterruptedInstalls(garage, (id, path) => {
    if (unread) return true
    const approval = approvals[id]
    if (!approval) return false
    if (sameFiles(filesOf(join(communityDir(garage), id)), approval.sha256)) {
      // Turning on one that froze Kothar again is the user's word for that version, not for the one before it.
      return approval.previous !== undefined && !approval.froze && sameFiles(filesOf(path), approval.previous.sha256)
    }
    if (sameFiles(filesOf(path), approval.sha256)) putBack(garage, id, path)
    return false
  })
}
