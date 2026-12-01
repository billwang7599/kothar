// Full Disk Access on macOS, for Settings → General → macOS. macOS charges a file access to the app responsible for the
// process that made it, and engines, git and MCP servers all run as Kothar's children. So Kothar gets "Kothar would like
// to access your Documents folder" each time one of them first opens a protected folder (Documents, Desktop, Downloads,
// iCloud Drive, removable drives, other apps' data). Full Disk Access, turned on once in System Settings, ends them all.
//
// Whether it's on: the TCC database itself is readable only with Full Disk Access. Opening it never shows a prompt, as
// Full Disk Access is one apps can't ask for; without it the open fails at once with EPERM.
import { openSync, closeSync } from 'node:fs'
import { join } from 'node:path'

export type FullDiskAccess = 'on' | 'off' | 'unknown'

/** System Settings → Privacy & Security → Full Disk Access. */
export const FULL_DISK_ACCESS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'

export const tccDatabase = (home: string) => join(home, 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db')

/** Whether this app has Full Disk Access: read from whether it can open the user's TCC database. */
export function fullDiskAccess(home: string, open: (path: string) => void = (path) => closeSync(openSync(path, 'r'))): FullDiskAccess {
  try {
    open(tccDatabase(home))
    return 'on'
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code
    return code === 'EPERM' || code === 'EACCES' ? 'off' : 'unknown'
  }
}
