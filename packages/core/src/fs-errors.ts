// File-system errors in plain words: one sentence naming the path, instead of Node's "EACCES: permission denied, mkdir …".
import { dirname, sep } from 'node:path'
import { within } from './util.ts'

type FsError = Error & { code?: string; path?: string }

const SENTENCES: Record<string, (path: string) => string> = {
  EACCES: (path) => `Kothar doesn't have permission to use ${path}.`,
  EPERM: (path) => `Kothar doesn't have permission to use ${path}.`,
  ENOENT: (path) => `${path} doesn't exist.`,
  EROFS: (path) => `${path} is on a disk that can't be written to.`,
  ENOTDIR: (path) => `Part of ${path} is a file, not a folder.`,
  EISDIR: (path) => `${path} is a folder, not a file.`,
  EEXIST: (path) => `${path} already exists.`,
  ENOSPC: (path) => `The disk that holds ${path} is full.`,
  EDQUOT: (path) => `The disk that holds ${path} is full.`,
  ENAMETOOLONG: (path) => `${path} is too long a path.`,
  ELOOP: (path) => `${path} leads to a loop of links.`,
  EBUSY: (path) => `${path} is in use by another app.`,
}

/** Whether the error says there's no such file. Any other one (a permission, a disk error) says nothing about it. */
export const saysMissing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(String((error as FsError | undefined)?.code))

/**
 * The error as one plain sentence naming the path it was about (or `path`, when it doesn't say); undefined when it
 * isn't a file-system error.
 */
export function plainFsError(error: unknown, path?: string): string | undefined {
  const { code, path: own } = (error ?? {}) as FsError
  const sentence = code ? SENTENCES[code] : undefined
  const about = own ?? path
  return sentence && about ? sentence(about) : undefined
}

// The folder just inside parent that path is in, as /Users/me for a path in /Users.
const childIn = (parent: string, path: string) => {
  const inside = parent.endsWith(sep) ? parent : parent + sep
  const name = path.startsWith(inside) ? path.slice(inside.length).split(sep)[0] : ''
  return name ? inside + name : undefined
}

// What the system says of a folder that can't be made because the one it belongs in isn't there: /Users and /Volumes
// are the system's own, so a permission error more often than a missing folder.
const CANT_MAKE = ['EACCES', 'EPERM', 'ENOENT', 'ENOTSUP']

/** The user's home folder path is in, when this computer has no such user: saved on another one, or by another username. */
export const missingHome = (path: string, home: string, exists: (path: string) => boolean) =>
  [...new Set([dirname(home), '/Users', '/home'])]
    .filter((parent) => parent !== sep)
    .flatMap((parent) => childIn(parent, path) ?? [])
    .find((folder) => !within(home, folder) && !exists(folder))

/**
 * Why a chat's work folder can't be made, and what to do, in plain words; undefined when it isn't a file-system error.
 * whose: "this space", or the name of a chat that always uses the folder chosen in Settings (Home), so choosing another
 * is enough. A space keeps the folder it got first, so it takes a new space. chosen: the folder chosen in Settings.
 */
export function workFolderError(
  error: unknown,
  workDir: string,
  at: { whose: string; follows: boolean; chosen?: string; home: string; exists: (path: string) => boolean },
): string | undefined {
  const code = String((error as FsError | undefined)?.code)
  const folder = `Kothar can't use ${at.whose}'s work folder`
  if (CANT_MAKE.includes(code)) {
    const gone = missingHome(workDir, at.home, at.exists)
    if (gone) {
      const pick = 'choose a new work folder in Settings → General'
      const stale = !at.chosen || missingHome(at.chosen, at.home, at.exists) !== undefined
      const next = at.follows ? pick : stale ? `${pick}, then make a new space` : 'make a new space'
      return `${folder}, ${workDir}, because this computer has no ${gone}. This happens when Kothar's main folder came from another Mac or username. To carry on, ${next}.`
    }
    const disk = childIn('/Volumes', workDir)
    if (disk && !at.exists(disk)) return `${folder}, ${workDir}, because the disk "${disk.slice('/Volumes/'.length)}" isn't connected.`
  }
  // Something that isn't a folder is where it should be.
  const plain = plainFsError({ code: code === 'EEXIST' ? 'ENOTDIR' : code }, workDir)
  return plain && `${folder}. ${plain}`
}
