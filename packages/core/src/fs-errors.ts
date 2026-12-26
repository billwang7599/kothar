// File-system errors in plain words: one sentence naming the path, instead of Node's "EACCES: permission denied, mkdir …".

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
