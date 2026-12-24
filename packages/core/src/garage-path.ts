import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

// Where Kothar's main folder is, on its own so the kothar CLI finds the same one without loading the core.

/**
 * Kothar's garage: `~/Library/Application Support/Kothar` on macOS. Elsewhere (a Linux server) the XDG data folder,
 * `$XDG_DATA_HOME/kothar`, else `~/.local/share/kothar`; a garage already at the macOS path (made before Linux had
 * its own) is kept, so nothing goes missing.
 */
export function defaultGarage(
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = {},
  exists: (path: string) => boolean = existsSync,
) {
  const mac = join(home, 'Library', 'Application Support', 'Kothar')
  if (platform === 'darwin' || exists(mac)) return mac
  // The spec ignores a relative XDG_DATA_HOME.
  const data = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(home, '.local', 'share')
  return join(data, 'kothar')
}
