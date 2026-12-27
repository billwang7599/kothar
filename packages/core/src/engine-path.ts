// Where a headless Kothar (a Linux service under systemd, or a server under launchd) looks for engines. A service manager
// starts it with a short PATH (/usr/local/bin:/usr/bin:/bin...) and no login shell, so engines installed the usual ways
// (Claude Code's and Antigravity's installers in ~/.local/bin, npm under nvm or a user prefix, bun, cargo, OpenCode's
// installer) wouldn't be found. Their folders go after the PATH it was given, so a PATH set on purpose still wins. The
// macOS app gets its PATH from the login shell instead (packages/desktop shell-path.ts).
import { existsSync, readdirSync } from 'node:fs'
import { delimiter, join } from 'node:path'

const USER_DIRS = ['.local/bin', 'bin', '.npm-global/bin', '.npm/bin', '.bun/bin', '.cargo/bin', '.volta/bin', '.deno/bin', '.opencode/bin']
const SYSTEM_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin']

// nvm's Node versions, newest first ("v22.3.0" before "v20.11.1").
const nvmBins = (home: string, list: (dir: string) => string[]) => {
  const versions = join(home, '.nvm', 'versions', 'node')
  const parts = (v: string) => v.replace(/^v/, '').split('.').map(Number)
  const newer = (a: string, b: string) => {
    const [x, y] = [parts(a), parts(b)]
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0)
    return 0
  }
  try {
    return list(versions).filter((v) => /^v\d/.test(v)).sort(newer).map((v) => join(versions, v, 'bin'))
  } catch {
    return []
  }
}

/** The PATH to run engines with: path as given, then the usual install folders that exist and aren't on it yet. */
export function enginePath(
  path: string | undefined,
  home: string,
  { exists = existsSync, list = (dir: string) => readdirSync(dir) }: { exists?: (dir: string) => boolean; list?: (dir: string) => string[] } = {},
) {
  const given = (path ?? '').split(delimiter).filter(Boolean)
  const extra = [...USER_DIRS.map((dir) => join(home, dir)), ...nvmBins(home, list), ...SYSTEM_DIRS].filter((dir) => exists(dir))
  return [...new Set([...given, ...extra])].join(delimiter)
}
