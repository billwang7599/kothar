// Kothar's sandbox on Linux: bubblewrap (bwrap), when it's installed and the kernel lets it make a user namespace. It
// keeps the macOS profile's rules (machine.ts sandboxed): everything readable, network on, writes only to the writable
// paths, read-only paths kept read-only inside them. bwrap does this with mounts: the whole file system read-only, then
// each writable path bound writable over it, then each read-only one bound read-only over that. Mounts are checked by
// the kernel on the real file, so a symlink, `..` or a hard link can't lead a write out of them.
//
// Mounts can't match a name that doesn't exist yet, as the macOS profile's prefix rules (`auth.json*`) do. For those
// the folder they're in is bound writable and every entry already there that doesn't match is bound read-only over
// it: matching files can be written, renamed onto and created (a login refresh's lock and temp files), and nothing
// that was there can be changed, moved or deleted. What that can't stop, the plan lists as gaps (bwrapPlan), and the
// machine says so once: new files with other names in such a folder, and a read-only path that doesn't exist yet.
// A folder with a symlink among its other entries isn't opened at all (a symlink can't be pinned: it could be
// swapped for a file), only its existing matching files.
//
// Beyond the macOS rules: a new process namespace with its own /proc (no other process is visible or reachable, and
// everything in the sandbox ends with it), and the user's runtime folder (/run/user/<uid>) hidden. That folder holds the
// session D-Bus socket, through which a sandboxed command can ask the user's systemd to run anything outside the
// sandbox (tested: StartTransientUnit wrote a file outside it). The macOS profile leaves its like open (launchd,
// Apple Events), as it allows everything but writes; docs/decisions.md.
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, join, sep } from 'node:path'
import type { Sandbox } from './shared.ts'
import { within } from './util.ts'

// What every sandbox starts from. --unshare-pid gives it its own /proc; the engine stays in the process group Kothar
// signals, so it still gets SIGTERM first and can stop cleanly. Not --die-with-parent: that SIGKILLs the engine the
// moment bwrap gets the SIGTERM, before it can stop on its own (tested).
const BASE = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid']

type Matcher = { name: string; prefix: boolean }
const matches = (entry: string, rules: Matcher[]) => rules.some((rule) => (rule.prefix ? entry.startsWith(rule.name) : entry === rule.name))
const depth = (path: string) => path.split(sep).length
const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
const exists = (path: string) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

export type BwrapPlan = { args: string[]; gaps: string[] }

/**
 * The bwrap arguments that run command in sandbox. realPath resolves symlinks of a path that may not exist (machine.ts).
 * home: a folder that is home or holds it is never opened for a name that doesn't exist yet (that would let every new
 * file in it through), and runtimeDir is hidden when it exists.
 */
export function bwrapPlan(
  command: string,
  args: string[],
  sandbox: Sandbox,
  { home, runtimeDir, realPath }: { home: string; runtimeDir?: string; realPath: (path: string) => string },
): BwrapPlan {
  const gaps: string[] = []
  const writable = [...sandbox.writable, ...(sandbox.tmpDir ? [sandbox.tmpDir] : [])]
  const binds = new Set<string>()
  const folders = new Map<string, Matcher[]>()
  for (const path of writable) {
    const prefix = path.endsWith('*')
    const real = realPath(prefix ? path.slice(0, -1) : path)
    if (!prefix && exists(real)) {
      binds.add(real)
      continue
    }
    const folder = dirname(real)
    if (!isDir(folder)) continue
    if (folder === sep || within(home, folder)) {
      gaps.push(`${real} can't be created, as it would open ${folder} to new files`)
      continue
    }
    folders.set(folder, [...(folders.get(folder) ?? []), { name: basename(real), prefix }])
  }
  const covered = (path: string) => [...binds].some((bind) => within(path, bind))
  // Writable mounts, shallow first so deeper ones land on top; at one depth, a pin before a writable bind of the same.
  const mounts: { path: string; writable: boolean }[] = [...binds].map((path) => ({ path, writable: true }))
  for (const [folder, rules] of folders) {
    if (covered(folder)) continue
    const entries = readdirSync(folder)
    const pinned = entries.filter((entry) => !matches(entry, rules))
    const symlink = pinned.find((entry) => lstatSync(join(folder, entry)).isSymbolicLink())
    const matching = entries.filter((entry) => matches(entry, rules)).map((entry) => join(folder, entry))
    if (symlink !== undefined) {
      gaps.push(`only existing files can be written in ${folder}, as it holds a symlink (${symlink})`)
      for (const path of matching) if (!covered(path)) mounts.push({ path, writable: true })
      continue
    }
    gaps.push(`new files can be created in ${folder}`)
    mounts.push({ path: folder, writable: true })
    for (const entry of pinned) mounts.push({ path: join(folder, entry), writable: false })
  }
  mounts.sort((a, b) => depth(a.path) - depth(b.path) || Number(a.writable) - Number(b.writable))

  // Read-only paths last, so they win over any writable one around them, as in the macOS profile.
  const readOnly: string[] = []
  const writableNow = (path: string) => [...mounts].reverse().find((mount) => within(path, mount.path))?.writable === true
  for (const path of sandbox.readOnly ?? []) {
    const prefix = path.endsWith('*')
    const real = realPath(prefix ? path.slice(0, -1) : path)
    if (!prefix) {
      if (exists(real)) readOnly.push(real)
      else if (writableNow(real)) gaps.push(`${real} doesn't exist, so it can be created`)
      continue
    }
    const folder = dirname(real)
    if (isDir(folder)) {
      for (const entry of readdirSync(folder)) if (entry.startsWith(basename(real))) readOnly.push(join(folder, entry))
    }
    if (writableNow(join(folder, basename(real)))) gaps.push(`new files starting ${real} can be created`)
  }
  readOnly.sort((a, b) => depth(a) - depth(b))

  return {
    args: [
      ...BASE,
      ...(runtimeDir && isDir(runtimeDir) ? ['--tmpfs', runtimeDir] : []),
      ...mounts.flatMap(({ path, writable }) => [writable ? '--bind' : '--ro-bind', path, path]),
      ...readOnly.flatMap((path) => ['--ro-bind', path, path]),
      '--',
      command,
      ...args,
    ],
    gaps,
  }
}

/** Where bwrap is: KOTHAR_BWRAP if set (a path), else the first on PATH or in /usr/bin. Undefined if there's none. */
export function findBwrap(env: Record<string, string | undefined>): string | undefined {
  const named = env.KOTHAR_BWRAP
  if (named !== undefined) return named && existsSync(named) ? named : undefined
  const dirs = [...(env.PATH ?? '').split(delimiter).filter(Boolean), '/usr/bin', '/bin']
  return dirs.map((dir) => join(dir, 'bwrap')).find((path) => existsSync(path))
}

/**
 * Whether this bwrap can make a sandbox here, or why not, in words for the user. Some systems keep unprivileged user
 * namespaces off (a sysctl, or AppArmor on Ubuntu without bwrap's profile), and a container may not allow them either.
 */
export function bwrapWorks(bwrap: string | undefined): { ok: true } | { ok: false; why: string } {
  if (!bwrap) return { ok: false, why: 'bubblewrap (bwrap) isn’t installed' }
  try {
    execFileSync(bwrap, [...BASE, '--', 'true'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 5000 })
    return { ok: true }
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    return { ok: false, why: `bubblewrap (${bwrap}) can’t make a sandbox here: ${stderr || (error as Error).message}` }
  }
}

// Made before bwrap runs: a writable temp folder must exist to be bound.
export const ensureDir = (dir: string) => mkdirSync(dir, { recursive: true })
