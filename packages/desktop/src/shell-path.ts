import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

const MARK = '__KOTHAR_PATH__'
export const SHELL_TIMEOUT_MS = 5000

// Where engines usually live when the login shell can't be asked: Homebrew, npm's and pipx's user folders.
export const fallbackDirs = (home = homedir()) => [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(home, '.local', 'bin'),
  join(home, '.npm-global', 'bin'),
  join(home, '.bun', 'bin'),
]

// Joins the PATHs in order, keeping each folder once and dropping empty entries.
export function mergePaths(...paths: (string | undefined)[]) {
  const seen = new Set<string>()
  for (const path of paths) for (const dir of path?.split(delimiter) ?? []) if (dir) seen.add(dir)
  return [...seen].join(delimiter)
}

// Each NAME=value line the shell printed, for the names asked for.
function valuesIn(text: string, names: readonly string[]) {
  const lines = text.split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const)
  return Object.fromEntries(lines.filter(([name, value]) => names.includes(name) && value))
}

// What an interactive login shell sets up: its PATH, which is where nvm, Homebrew and npm put engines, and those of
// `names` it exports. Rc files may print banners, so the PATH sits between markers. env lists the rest, as a shell's own
// way to print a variable that may be unset differs. Undefined when the shell fails, takes too long or is stopped.
export function loginShellEnv(
  names: readonly string[] = [],
  shell = process.env.SHELL || '/bin/zsh',
  run: typeof execFile = execFile,
  signal?: AbortSignal,
): Promise<Record<string, string> | undefined> {
  const others = names.length ? `; /usr/bin/env | /usr/bin/grep -E '^(${names.join('|')})='; true` : ''
  return new Promise((resolve) => {
    const child = run(
      shell,
      ['-ilc', `printf '%s\\n' "${MARK}\${PATH}${MARK}"${others}`],
      // SIGKILL: an interactive shell ignores SIGTERM, so one stuck in its rc file would hold the start for good.
      { timeout: SHELL_TIMEOUT_MS, killSignal: 'SIGKILL', encoding: 'utf8', env: { ...process.env, TERM: 'dumb' } },
      (error, stdout) => {
        const found = !error && String(stdout).split(MARK)
        resolve(found && found.length >= 3 ? { ...valuesIn(found.slice(2).join(MARK), names), PATH: found[1]! } : undefined)
      },
    )
    // execFile's own signal option would send the SIGTERM.
    signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true })
  })
}

// An app opened from Finder gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), which misses every engine. This puts
// the login shell's PATH first, then common install folders, then whatever the app started with. Anything else the shell
// was asked for is added where the app started without it.
export async function fixEnv(env: NodeJS.ProcessEnv = process.env, ask = () => loginShellEnv([], env.SHELL)) {
  const { PATH: shellPath, ...others } = (await ask()) ?? {}
  env.PATH = mergePaths(shellPath, shellPath ? undefined : fallbackDirs().join(delimiter), env.PATH)
  for (const [name, value] of Object.entries(others)) env[name] ??= value
  return env.PATH
}
