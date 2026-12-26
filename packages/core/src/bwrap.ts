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
//
// Read-only mounts don't stop connect() on a Unix socket, so a program outside that runs commands or writes files when
// asked over one (tmux, an editor server, Docker, pm2...) would write for the sandbox. Their sockets are kept out of
// sight (socketShields): an existing socket folder gets an empty tmpfs over it, an existing socket /dev/null (connect
// is refused). A mount can't cover what doesn't exist on the read-only root, so for a socket that may appear later:
// - in a shared folder made fresh (/run, pm2's home): a tmpfs over the folder with what was there bound back, read-only,
//   minus the shielded entries. Anything made there later stays out of sight, as does an entry deleted and made again
//   outside (the kernel then drops the bind, leaving the tmpfs's empty stand-in). Too slow for /tmp: bwrap's cost per
//   bind grows with the mounts already made (460 entries took 160 ms against 5, and it stops at 9,000 arguments).
// - a per-user folder of an installed program (/tmp/tmux-<uid>): made first, mode 700 as the program makes it, so
//   it can be covered; the program then uses that folder.
// - anything else that is missing while its program is installed is a gap, said once.
// A covered folder, and the runtime folder, get mode 700 (--perms): tmux refuses a socket folder others can read, so an
// agent's own tmux couldn't start in it.
// bubblewrap 0.5.0 or newer is needed (bwrapWorks): 0.4 can't put /dev/null over a socket (it only mounts over an
// existing regular file, else tries to create one), so any send would stop while a covered socket exists, and it
// doesn't know --perms. Leaving those sockets reachable on 0.4 instead would be worse than refusing.
// A folder is never covered whole when it is or holds home, a writable path or a read-only one, or can be written (the
// deepest mount over it is writable): the tmpfs would hide the user's files and keep the agent's writes there only
// until the sandbox ends (lost without a word). Only the sockets in it now are covered, and the gap is said. A folder
// in home outside every writable path (~/.screen), or pinned read-only in a folder opened for a new name
// (/tmp/tmux-<uid> beside /tmp/job-*), is still covered whole; so is tmux's own per-user folder in a writable /tmp,
// unless reached through a symlink: it holds only tmux's sockets. In a writable path an ordinary file with a shielded
// name is left alone (/dev/null over it would swallow writes); only a real socket is covered. A symlink with a
// shielded name is followed only to a socket, or, for a named shield, to a folder (a moved SCREENDIR); it is skipped
// when it leads to an ordinary file (covering that would hide it, or swallow writes to it), nowhere (bwrap can't mount
// over nothing), or, for a name ending in `*`, to a folder (anyone can make one in /tmp).
// A socket gone between the plan and bwrap's start makes bwrap stop before the engine runs; the machine then plans
// again and starts once more (machine.ts).
//
// What Kothar keeps from every sandbox (kept-paths.ts) is hidden last, over everything above. Tested on a real kernel:
// a mount over a file, or over a folder, goes when that file is replaced or that folder deleted outside, even by another
// namespace, and the running sandbox then reads the new one. So nothing that can be replaced is mounted over itself:
// - a folder that is never deleted (Kept.folder) gets an empty tmpfs: whatever is written there later stays hidden;
// - for anything else, there yet or not, the folder it's in gets one, with every other entry bound back. In that folder
//   itself a running sandbox sees other files as they were when it started, not ones added or replaced since, and can't
//   add any (an error, not a lost write); folders in it are live. When that folder is missing too, the nearest one there is.
// - where that can't be done (home or above, a folder that can't be listed or holds too many entries, and a file a kept
//   symlink leads to), what's there now is mounted over itself, and the plan lists the gap.
// The session's own key folder (Sandbox.own) is then bound back, writable, on its own. Undoing a cover from inside needs
// a new user namespace, where the kernel locks these mounts (tested).
import { execFileSync } from 'node:child_process'
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, sep } from 'node:path'
import type { Kept } from './kept-paths.ts'
import type { Sandbox } from './shared.ts'
import { within } from './util.ts'

// What every sandbox starts from. --unshare-pid gives it its own /proc; the engine stays in the process group Kothar
// signals, so it still gets SIGTERM first and can stop cleanly. Not --die-with-parent: that SIGKILLs the engine the
// moment bwrap gets the SIGTERM, before it can stop on its own (tested).
const BASE = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid']

type Matcher = { name: string; prefix: boolean }
const matches = (entry: string, rules: Matcher[]) => rules.some((rule) => (rule.prefix ? entry.startsWith(rule.name) : entry === rule.name))
const depth = (path: string) => path.split(sep).length
// Neither throws for a missing path: a plan checks dozens of them on every send, and a thrown error costs far more.
const isDir = (path: string) => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
  } catch {
    return false
  }
}
const lstatOf = (path: string) => {
  try {
    return lstatSync(path, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}
const statOf = (path: string) => {
  try {
    return statSync(path, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}
const exists = (path: string) => {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined
  } catch {
    return false
  }
}

export type BwrapPlan = { args: string[]; gaps: string[] }

/**
 * A socket, or a folder of them, a program outside listens on that the sandbox must not reach. path may end in `*`:
 * every name starting so in its folder. program: whose it is; if path is missing while that program is installed,
 * a folder is made (mode 700) and covered, anything else is a gap.
 */
export type Shield = { path: string; program?: string; folder?: true }

export type ShieldOptions = {
  shields?: Shield[]
  // Shared folders made fresh (see the top of this file), when they exist and aren't home or above it.
  fresh?: string[]
  // Whether a program is on the PATH. Without it, nothing missing is made or reported.
  installed?: (program: string) => boolean
}

// One mount: the path it's at and bwrap's arguments for it.
type Mount = { path: string; args: string[] }

// Binding a folder's entries back one by one costs more the more there are (299 took 230 ms against 20, on a busy
// computer).
const MAX_BOUND_BACK = 300

// An empty tmpfs over a folder, mode 700: tmux, screen and Emacs refuse a socket folder others can read, and the
// runtime folder must be 700.
const cover = (path: string) => ['--perms', '0700', '--tmpfs', path]

/**
 * The mounts that hide what's kept (see the top of this file), to go after `before`, everything mounted so far. Those of
 * before that a cover buries are made again on top of it. mayWrite: whether the sandbox may write a path so far; canCover:
 * whether a folder may be covered with its entries bound back; unseen: already out of sight.
 */
function keptMounts(
  kept: Kept[],
  own: string | undefined,
  before: Mount[],
  {
    realPath,
    mayWrite,
    canCover,
    unseen,
  }: {
    realPath: (path: string) => string
    mayWrite: (path: string) => boolean
    canCover: (folder: string) => boolean
    unseen: (path: string) => boolean
  },
): BwrapPlan {
  const gaps: string[] = []
  const whole = new Set<string>()
  // Folders covered with their entries bound back, except these names.
  const around = new Map<string, Set<string>>()
  const inPlace = new Set<string>()
  for (const { path, folder } of kept) {
    if (folder && isDir(path)) {
      whole.add(realPath(path))
      continue
    }
    // As named: a symlink itself is hidden with its folder, and what it leads to after.
    let at = join(realPath(dirname(path)), basename(path))
    if (lstatOf(at)?.isSymbolicLink()) inPlace.add(realPath(at))
    while (!isDir(dirname(at))) at = dirname(at)
    if (canCover(dirname(at))) around.set(dirname(at), (around.get(dirname(at)) ?? new Set()).add(basename(at)))
    else inPlace.add(at)
  }
  const isHidden = (path: string) =>
    unseen(path) || [...whole].some((folder) => within(path, folder)) || [...around].some(([folder, names]) => [...names].some((name) => within(path, join(folder, name))))
  const args: string[] = []
  const covered: string[] = []
  // Outer folders first, so an inner one's cover lands on what the outer one bound back.
  for (const folder of [...new Set([...whole, ...around.keys()])].sort((a, b) => depth(a) - depth(b))) {
    if (unseen(folder)) continue
    const names = whole.has(folder) ? undefined : around.get(folder)
    // Inside something hidden already.
    if (names && isHidden(folder)) continue
    args.push(...cover(folder))
    covered.push(folder)
    if (!names) continue
    for (const entry of listFolder(folder) ?? []) {
      if (names.has(entry.name)) continue
      const at = join(folder, entry.name)
      if (!entry.isSymbolicLink()) args.push(mayWrite(at) ? '--bind-try' : '--ro-bind-try', at, at)
      else {
        try {
          args.push('--symlink', readlinkSync(at), at)
        } catch {}
      }
    }
    for (const mount of before) if (mount.path !== folder && within(mount.path, folder) && !isHidden(mount.path)) args.push(...mount.args)
  }
  for (const path of inPlace) {
    if (isHidden(path)) continue
    if (isDir(path)) {
      args.push(...cover(path))
      covered.push(path)
    } else if (exists(path)) args.push('--ro-bind', '/dev/null', path)
    gaps.push(`${path} is kept from agents, but one already working can read it if it's ${exists(path) ? 'replaced' : 'made'} meanwhile`)
  }
  if (own) args.push('--bind', realPath(own), realPath(own))
  // A write to a cover fails instead of vanishing with the sandbox. Not what's mounted inside it, own included.
  return { args: [...args, ...covered.flatMap((folder) => ['--remount-ro', folder])], gaps }
}

/**
 * The bwrap arguments that run command in sandbox, with what's kept (kept-paths.ts) hidden. realPath resolves symlinks
 * of a path that may not exist (machine.ts). home: a folder that is home or holds it is never opened for a name that doesn't exist yet (that would let every new
 * file in it through), and runtimeDir is hidden when it exists.
 */
export function bwrapPlan(
  command: string,
  args: string[],
  sandbox: Sandbox,
  {
    home,
    runtimeDir,
    realPath,
    kept,
    shields = [],
    fresh = [],
    installed: isInstalled = () => false,
  }: { home: string; runtimeDir?: string; realPath: (path: string) => string; kept: Kept[] } & ShieldOptions,
): BwrapPlan {
  const gaps: string[] = []
  const gapOnce = (text: string) => gaps.includes(text) || gaps.push(text)
  // The folders the sandbox uses: none is ever covered whole.
  const used = [home]
  const writable = [...sandbox.writable, ...(sandbox.tmpDir ? [sandbox.tmpDir] : [])]
  const binds = new Set<string>()
  const folders = new Map<string, Matcher[]>()
  for (const path of writable) {
    const prefix = path.endsWith('*')
    const real = realPath(prefix ? path.slice(0, -1) : path)
    used.push(prefix ? dirname(real) : real)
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
    used.push(prefix ? dirname(real) : real)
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

  // Sockets out of reach: what exists now, and what's missing. Several shields share a folder (/tmp), listed once.
  // undefined: a folder that's there but can't be listed (LXD's and Incus's are 0711).
  const listed = new Map<string, Dirent[] | undefined>()
  const list = (folder: string) => {
    if (!listed.has(folder)) listed.set(folder, listFolder(folder))
    return listed.get(folder)
  }
  // Is or holds a path the sandbox uses, or can be written now (the deepest mount over it is writable: a folder pinned
  // read-only in an opened one can't be, so nothing the agent writes there is lost).
  const holdsUsed = (folder: string) => folder === sep || used.some((path) => within(path, folder))
  const inUse = (folder: string) => holdsUsed(folder) || writableNow(folder)
  // tmux's own per-user folders (folder: true, named tmux-<uid>, not reached through a symlink): they hold only tmux's
  // sockets, so they're covered whole even inside a writable path (/tmp itself, say), but never when they are or hold
  // a path the sandbox uses.
  const tmuxOwn = new Set<string>()
  const isTmuxOwn = (shield: Shield, path: string) => shield.folder === true && shield.program === 'tmux' && /^tmux-\d+$/.test(basename(path))
  // Looked up again on each plan (a program installed meanwhile counts), once per program.
  const found = new Map<string, boolean>()
  const installed = (program: string) => found.get(program) ?? found.set(program, isInstalled(program)).get(program)!
  const present = new Set<string>()
  const missing: Shield[] = []
  // Many shields share a folder (/tmp, /run, /var/lib), resolved once; a shield itself only when it's a symlink.
  const realFolders = new Map<string, string>()
  const realFolder = (folder: string) => realFolders.get(folder) ?? realFolders.set(folder, realPath(folder)).get(folder)!
  for (const shield of shields) {
    const prefix = shield.path.endsWith('*')
    const path = prefix ? shield.path.slice(0, -1) : shield.path
    const folder = realFolder(dirname(path))
    const real = join(folder, basename(path))
    if (prefix) {
      const entries = list(folder)
      if (!entries) gapOnce(`${folder} can't be listed, so sockets there starting ${basename(real)} other than those named aren't hidden`)
      for (const entry of entries ?? []) {
        if (!entry.name.startsWith(basename(real))) continue
        const at = join(folder, entry.name)
        if (!entry.isSymbolicLink()) present.add(at)
        else if (statOf(at)?.isSocket()) present.add(realPath(at))
      }
      continue
    }
    const stat = lstatOf(real)
    if (!stat) missing.push({ ...shield, path: real })
    else if (!stat.isSymbolicLink()) {
      present.add(real)
      if (stat.isDirectory() && isTmuxOwn(shield, real)) tmuxOwn.add(real)
    } else {
      const target = statOf(real)
      if (target?.isSocket() || target?.isDirectory()) present.add(realPath(real))
    }
  }
  const freshArgs: string[] = []
  const freshFolders: string[] = []
  const boundBack = new Set<string>()
  for (const path of [...fresh].sort((a, b) => depth(a) - depth(b))) {
    const folder = realPath(path)
    // Not under any mount either: one bound later (a pin too) would be laid over the tmpfs, undoing it.
    if (inUse(folder) || mounts.some((mount) => within(folder, mount.path)) || !isDir(folder) || freshFolders.includes(folder)) continue
    const entries = list(folder)
    if (!entries) continue
    freshFolders.push(folder)
    freshArgs.push('--tmpfs', folder)
    for (const entry of entries) {
      const at = join(folder, entry.name)
      if (present.has(at) || missing.some((shield) => shield.path === at)) continue
      boundBack.add(at)
      if (!entry.isSymbolicLink()) freshArgs.push('--ro-bind-try', at, at)
      else {
        try {
          freshArgs.push('--symlink', readlinkSync(at), at)
        } catch {}
      }
    }
  }
  // Under a fresh folder, out of sight unless its first part there was bound back.
  const unseen = (path: string) =>
    freshFolders.some((folder) => path !== folder && within(path, folder) && !boundBack.has(join(folder, path.slice(folder.length + 1).split(sep)[0]!)))
  const hides: string[] = [...present].filter((path) => !unseen(path))
  for (const shield of missing) {
    if (unseen(shield.path) || !shield.program || !installed(shield.program)) continue
    if (shield.folder && isDir(dirname(shield.path))) {
      try {
        mkdirSync(shield.path, { mode: 0o700 })
        hides.push(shield.path)
        if (isTmuxOwn(shield, shield.path)) tmuxOwn.add(shield.path)
        continue
      } catch {}
    }
    gaps.push(`${shield.path} doesn't exist yet, so ${shield.program} could make a socket there that this sandbox reaches`)
  }
  hides.sort((a, b) => depth(a) - depth(b))
  const hideMounts: Mount[] = []
  const nothingAt = (path: string) => hideMounts.push({ path, args: ['--ro-bind', '/dev/null', path] })
  for (const path of hides) {
    if (!isDir(path)) {
      // In a writable path, only a real socket: /dev/null over an ordinary file would swallow the agent's writes to it.
      if (!writableNow(path) || statOf(path)?.isSocket()) nothingAt(path)
    } else if (!inUse(path) || (tmuxOwn.has(path) && !holdsUsed(path))) hideMounts.push({ path, args: cover(path) })
    else {
      gapOnce(`${path} isn't hidden whole, as the sandbox uses it: a socket made there later is reached`)
      for (const entry of list(path) ?? []) if (entry.isSocket()) nothingAt(join(path, entry.name))
    }
  }

  const all: Mount[] = [
    ...(runtimeDir && isDir(runtimeDir) && !unseen(runtimeDir) ? [{ path: runtimeDir, args: cover(runtimeDir) }] : []),
    ...mounts.map(({ path, writable }) => ({ path, args: [writable ? '--bind' : '--ro-bind', path, path] })),
    ...readOnly.map((path) => ({ path, args: ['--ro-bind', path, path] })),
    ...hideMounts,
  ]
  const hidden = keptMounts(kept, sandbox.own, all, {
    realPath,
    unseen,
    mayWrite: (path) => writableNow(path) && !readOnly.some((locked) => within(path, locked)),
    canCover: (folder) =>
      folder !== sep && !within(home, folder) && !freshFolders.some((made) => within(made, folder)) && (listFolder(folder)?.length ?? Infinity) <= MAX_BOUND_BACK,
  })
  gaps.push(...hidden.gaps)

  return {
    args: [
      ...BASE,
      ...freshArgs,
      ...all.flatMap((mount) => mount.args),
      ...hidden.args,
      ...freshFolders.toReversed().flatMap((folder) => ['--remount-ro', folder]),
      '--',
      command,
      ...args,
    ],
    gaps,
  }
}

// A folder's entries: none for a missing one, undefined for one that's there but can't be listed.
const listFolder = (folder: string): Dirent[] | undefined => {
  try {
    return readdirSync(folder, { withFileTypes: true })
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR' ? [] : undefined
  }
}

/** Where bwrap is: KOTHAR_BWRAP if set (a path), else the first on PATH or in /usr/bin. Undefined if there's none. */
export function findBwrap(env: Record<string, string | undefined>): string | undefined {
  const named = env.KOTHAR_BWRAP
  if (named !== undefined) return named && existsSync(named) ? named : undefined
  const dirs = [...(env.PATH ?? '').split(delimiter).filter(Boolean), '/usr/bin', '/bin']
  return dirs.map((dir) => join(dir, 'bwrap')).find((path) => existsSync(path))
}

// A path from an address like DOCKER_HOST's: unix:///run/x.sock, or a plain absolute path.
const socketOf = (address: string | undefined) => {
  const path = address?.replace(/^unix:\/\//, '')
  return path && isAbsolute(path) ? path : undefined
}

/**
 * What socketShields keeps out of reach: the programs that run commands or write files for whoever reaches their
 * socket, where their documentation puts it, and where the environment moves it. The runtime folder (session bus,
 * rootless Docker and Podman, user libvirt, zellij, Emacs, VS Code when XDG_RUNTIME_DIR is set) is hidden on its own.
 */
export function socketShields(env: Record<string, string | undefined>, home: string, uid: number | undefined, user: string) {
  // tmux: TMUX_TMPDIR or /tmp; zellij, Emacs and Neovim: TMPDIR or /tmp.
  const temps = [...new Set(['/tmp', env.TMPDIR].filter((dir): dir is string => !!dir && isAbsolute(dir)))]
  const pm2 = env.PM2_HOME && isAbsolute(env.PM2_HOME) ? env.PM2_HOME : join(home, '.pm2')
  // Only absolute paths: a relative one would be taken from Kothar's folder, not the program's.
  const own = (path: string | undefined, program: string, folder?: true): Shield[] =>
    path && isAbsolute(path) ? [{ path, program, ...(folder && { folder }) }] : []
  const tmux = env.TMUX?.split(',')[0]
  const shields: Shield[] = [
    // Terminal multiplexers: a client can type into any pane, or start a window with any command.
    ...own(uid === undefined ? undefined : join(env.TMUX_TMPDIR && isAbsolute(env.TMUX_TMPDIR) ? env.TMUX_TMPDIR : '/tmp', `tmux-${uid}`), 'tmux', true),
    // $TMUX's socket alone, wherever it is (a project, home, /tmp); its folder only when that is the per-user one.
    ...own(tmux && isAbsolute(tmux) && basename(dirname(tmux)) === `tmux-${uid}` ? dirname(tmux) : tmux, 'tmux'),
    ...own(env.SCREENDIR, 'screen'),
    { path: '/run/screen', program: 'screen' },
    { path: `/tmp/screens/S-${user}` },
    { path: join(home, '.screen') },
    ...temps.flatMap((dir) => (uid === undefined ? [] : own(join(dir, `zellij-${uid}`), 'zellij', true))),
    ...own(env.ZELLIJ_SOCKET_DIR, 'zellij'),
    // Editor servers: Emacs evaluates Lisp, Neovim runs commands, VS Code's server installs extensions.
    ...temps.flatMap((dir) => (uid === undefined ? [] : own(join(dir, `emacs${uid}`), 'emacs', true))),
    ...own(socketOf(env.EMACS_SOCKET_NAME), 'emacs'),
    ...temps.flatMap((dir) => own(join(dir, `nvim.${user}`), 'nvim', true)),
    ...temps.flatMap((dir) => [{ path: join(dir, 'vscode-ipc-*') }, { path: join(dir, 'vscode-git-*') }]),
    // Runtimes that load code into a running process for whoever asks: .NET's diagnostic port, and a JVM's attach
    // socket once something has attached (the signal that opens a new one can't leave the process namespace).
    ...temps.flatMap((dir) => [{ path: join(dir, 'dotnet-diagnostic-*') }, { path: join(dir, '.java_pid*') }]),
    // Containers and VMs: a container run with the user's files (or /) mounted writes anything.
    ...own(socketOf(env.DOCKER_HOST), 'docker'),
    { path: '/run/docker.sock', program: 'docker' },
    { path: '/run/docker', program: 'docker' },
    { path: join(home, '.docker', 'desktop') },
    ...own(socketOf(env.CONTAINER_HOST), 'podman'),
    { path: '/run/podman', program: 'podman' },
    ...own(socketOf(env.CONTAINERD_ADDRESS), 'containerd'),
    ...['containerd', 'k3s', 'crio', 'buildkit'].map((name) => ({ path: `/run/${name}`, program: name === 'k3s' ? 'k3s' : name })),
    // Their folder is 0711 (entered, not listed), so the sockets are named outright as well: unix.socket, and
    // incus-user's unix.socket.user.
    ...[env.LXD_DIR, env.INCUS_DIR, '/var/snap/lxd/common/lxd', '/var/lib/lxd', '/var/lib/incus']
      .filter((dir): dir is string => !!dir && isAbsolute(dir))
      .flatMap((dir) => ['unix.socket', 'unix.socket.user', 'unix.socket*'].map((name) => ({ path: join(dir, name) }))),
    ...own(socketOf(env.INCUS_SOCKET), 'incus'),
    { path: '/run/lxd' },
    { path: '/run/incus' },
    { path: '/run/libvirt', program: 'libvirtd' },
    // WSL: init's interop servers, through which a Linux process starts Windows programs (/run/WSL/<pid>_interop).
    { path: '/run/WSL' },
    ...(env.WSL_INTEROP && isAbsolute(env.WSL_INTEROP) ? [{ path: env.WSL_INTEROP }] : []),
    // Process managers: pm2 and supervisord start any command they're sent.
    { path: join(pm2, 'rpc.sock'), program: 'pm2' },
    { path: join(pm2, 'pub.sock'), program: 'pm2' },
    { path: '/tmp/supervisor.sock', program: 'supervisord' },
    { path: '/run/supervisor.sock', program: 'supervisord' },
    // Every user's runtime folder: ours holds the session bus, the others' aren't ours to see.
    { path: '/run/user' },
  ]
  const fresh = ['/run', pm2, ...['/var/snap/lxd/common/lxd', '/var/lib/lxd', '/var/lib/incus'], ...(env.LXD_DIR ? [env.LXD_DIR] : []), ...(env.INCUS_DIR ? [env.INCUS_DIR] : [])]
  return { shields, fresh: fresh.filter((dir) => isAbsolute(dir)) }
}

/** Whether program is on env's PATH (or in /usr/bin, /usr/local/bin, /snap/bin). */
export const onPath = (env: Record<string, string | undefined>) => {
  const dirs = [...new Set([...(env.PATH ?? '').split(delimiter).filter(Boolean), '/usr/local/bin', '/usr/bin', '/bin', '/snap/bin'])]
  return (program: string) => dirs.some((dir) => existsSync(join(dir, program)))
}

/**
 * Whether this bwrap can make a sandbox here, or why not, in words for the user. Some systems keep unprivileged user
 * namespaces off (a sysctl, or AppArmor on Ubuntu without bwrap's profile), and a container may not allow them either.
 * One check, with --perms: it came in bubblewrap 0.5.0 (2021) with mounting over a socket, so a bwrap that doesn't know
 * it (0.4: Ubuntu 20.04, Debian 11, RHEL 8) is too old (top of this file).
 */
/**
 * Why Kothar can't sandbox, short for the user's toast (no path, no bwrap output: those stay in `why`, on the console).
 * Linux looks once per server start, so each says to restart Kothar once bubblewrap is fixed.
 */
export const NO_BWRAP_HINT = {
  missing: 'Install bubblewrap 0.5.0 or newer, then restart Kothar.',
  old: 'bubblewrap is too old here. Update it to 0.5.0 or newer, then restart Kothar.',
  broken: 'bubblewrap can’t make a sandbox here. The server’s log says why.',
}

export function bwrapWorks(bwrap: string | undefined): { ok: true } | { ok: false; why: string; hint: string } {
  if (!bwrap) return { ok: false, why: 'bubblewrap (bwrap) isn’t installed', hint: NO_BWRAP_HINT.missing }
  try {
    execFileSync(bwrap, [...BASE, '--perms', '0700', '--tmpfs', '/tmp', '--', 'true'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 5000 })
    return { ok: true }
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? '').trim()
    if (/^bwrap: Unknown option --perms$/m.test(stderr)) {
      return { ok: false, why: `bubblewrap (${bwrap}) is too old: Kothar needs 0.5.0 or newer. Install a newer one, or point KOTHAR_BWRAP to it`, hint: NO_BWRAP_HINT.old }
    }
    return { ok: false, why: `bubblewrap (${bwrap}) can’t make a sandbox here: ${stderr || (error as Error).message}`, hint: NO_BWRAP_HINT.broken }
  }
}

// Made before bwrap runs: a writable temp folder must exist to be bound.
export const ensureDir = (dir: string) => mkdirSync(dir, { recursive: true })
