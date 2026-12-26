// Deleting and listing where a failure isn't the same as nothing being there.
import { readdirSync, rmSync } from 'node:fs'

// A file or folder that can't be deleted just now stays, rather than its error stopping what comes after.
export const remove = (path: string) => {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    // Left on disk.
  }
}

// The names in a folder, none if there's no such folder. Throws when it can't be read just now.
export const namesIn = (dir: string) => {
  try {
    return readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
