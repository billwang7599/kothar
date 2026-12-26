// The files a turn changed, for the changes line under its reply: the core's own part of it, so the line works with no
// Git extension. Each file an edit tool names gets a copy of how it was before, taken when the tool call starts (before
// it runs) and only the first time in the turn. In a git folder, the turn also compares `git status` from when its
// session opened with how it is at the end, so files a command changed (a formatter, sed -i) are listed too.
//
// When the turn ends, each changed file's before and end copies go in the chat's folder, chats/<id>/changes/<key>/
// (<n>.before, <n>.after; a side that didn't exist has none), and its +/− counts go on its row. A diff is drawn from
// those copies, so it shows the file as it was when the reply ended, not as it is now. Binary files, files over
// MAX_FILE_BYTES and files that couldn't be read (or git couldn't show) are listed with no counts and no copies. A chat keeps at most
// MAX_KEPT_BYTES of copies; the oldest turns' go first, and their rows keep their counts.
//
// An ordinary turn's rows are made at once. A turn that changed many or big files makes them one file at a time, letting
// everything else in Kothar go on in between, and stops counting lines after COUNT_BUDGET_MS: the files left are listed
// without counts, and their diffs still open.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises'
import type { Chat } from './chat.ts'
import { saysMissing } from './fs-errors.ts'
import { READING_GIT } from './git.ts'
import { countLines, type LineDiff, unifiedPatch } from './line-diff.ts'
import type { ChangeItem, Machine } from './shared.ts'

const CHANGES_DIR = 'changes'
export const MAX_FILE_BYTES = 1024 * 1024
const MAX_KEPT_BYTES = 50 * 1024 * 1024
// The most files one turn lists; a turn that changed more lists the first ones.
const MAX_FILES = 200
// The most a turn may have changed for its rows to be made at once, as the turn ends: files, and characters in their
// before and end copies together. Such a turn takes a few ms.
const AT_ONCE_FILES = 20
const AT_ONCE_CHARS = 256 * 1024
// The longest one turn spends counting lines. On a busy server a rewritten file of 1,900 lines takes about 1 ms, one
// whose lines all moved about 80 ms and a rewritten one of 1 MB about 35 ms, so only a turn that rewrote dozens of files
// near MAX_FILE_BYTES, or shuffled many, gets here.
const COUNT_BUDGET_MS = 1000
// How many files git names are looked at before the rest of Kothar gets a turn.
const LOOKED_AT_ONCE = 100
// How long a git status may take before the turn lists only what its edit tools named.
const GIT_TIMEOUT_MS = 5_000
// The longest an asked-for git status waits for one already running in its folder, so that whoever asks meanwhile shares
// the next. Short next to an engine's start: the status from a turn's start must be taken before its agent changes
// anything, also in a big repo where each takes seconds.
const STATUS_WAIT_MS = 50
// Files a command changed that the line leaves out: lockfiles are noise next to what the agent meant to change.
const LOCKFILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'Cargo.lock', 'poetry.lock', 'uv.lock', 'Gemfile.lock', 'composer.lock', 'go.sum'])
// The most text a git folder's dirty files keep in memory from the session's start, so a command's change to a file
// that was already changed still gets counts. Past it, such a file is listed with no counts.
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024

// One way a file can be: absent, text, or listed without counts (binary, too big, or there but not readable: unread is
// then its size and time, which tell whether it changed all the same, or HEAD for one git couldn't show).
export type FileState = { absent: true } | { text: string } | { binary: true } | { big: true } | { unread: string }

const readState = (path: string): FileState => {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return { absent: true }
    if (stat.size > MAX_FILE_BYTES) return { big: true }
    const bytes = readFileSync(path)
    if (bytes.includes(0)) return { binary: true }
    return { text: bytes.toString('utf8') }
  } catch (error) {
    return saysMissing(error) ? { absent: true } : { unread: sigOf(path) }
  }
}

const textOf = (state: FileState) => ('text' in state ? state.text : undefined)
const sameState = (a: FileState, b: FileState) =>
  ('absent' in a && 'absent' in b) ||
  ('text' in a && 'text' in b && a.text === b.text) ||
  ('unread' in a && 'unread' in b && a.unread === b.unread)

// A folder the session can change: git ones are compared by status. folder is the one the user knows (a checkout's
// own folder), path where the session edits it.
export type FileRoot = { path: string; folder: string; git?: true }

// A git folder's dirty files when the session opened, by path inside it: their size and time, to tell a later change,
// and (while there's room) how they were, to count it. A deleted one is kept as absent: it takes no room.
type DirtyFile = { sig: string; before?: FileState }
type Dirty = ReadonlyMap<string, DirtyFile>
type Status = ReadonlyMap<string, string>

type Watch = {
  roots: FileRoot[]
  cwd: string
  // Each edited file's state before the turn's first edit to it, by absolute path, in the order they came.
  edited: Map<string, FileState>
  // Each git folder's status at the start, by its path; a status that failed or timed out leaves it out.
  start: Promise<Map<string, Dirty>>
  // The turn ran a command. Only then are git folders compared: a turn that ran none changed nothing that way, and a
  // subagent working in the same folder meanwhile isn't counted as this turn's.
  ranCommand?: true
}

// A changed file found at the turn's end: how it was before and how it is now.
type Found = { path: string; before: FileState; after: FileState; by?: 'command' }

export type TurnFilesDeps = {
  machine: Pick<Machine, 'run'>
  // Lets the rest of Kothar go on for a moment; tests count the times.
  breathe?: () => Promise<unknown>
  // The clock the counting budget is measured with.
  clock?: () => number
}

// A file's size and last change, to tell whether it changed without reading it.
const sigOf = (path: string) => {
  try {
    const stat = statSync(path)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return 'absent'
  }
}

// `git status --porcelain -z`, as each changed path's two-letter code; renames give their new path.
export function parsePorcelain(out: string): Map<string, string> {
  const files = new Map<string, string>()
  const parts = out.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (part.length < 4) continue
    const code = part.slice(0, 2)
    files.set(part.slice(3), code)
    // A rename or copy is followed by its old path.
    if (code[0] === 'R' || code[0] === 'C') i++
  }
  return files
}

// Whether a status code names a path HEAD doesn't have: untracked, added, or where a rename or copy went. In a merge
// conflict, AA and AU are files HEAD has.
const isNewCode = (code: string) => code === '??' || (/[ARC]/.test(code) && code !== 'AA' && code !== 'AU')

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * run, shared by everyone who asks for the same key at about the same time. A run is only ever shared by those who asked
 * before it started, so nobody gets an answer older than their question: one asked for while another runs starts when
 * that one ends, or after waitMs if it takes longer, and answers all who asked until then. With none running it starts
 * at once.
 */
export function sharedRuns<T>(run: (key: string) => Promise<T>, waitMs: number) {
  // For each key with a run going: the last one started, and the one not started yet.
  const going = new Map<string, { last: Promise<T>; next?: Promise<T> }>()
  const start = (key: string) => {
    const last = run(key)
    const entry: { last: Promise<T>; next?: Promise<T> } = { last }
    going.set(key, entry)
    const ended = () => {
      if (going.get(key) === entry && !entry.next) going.delete(key)
    }
    last.then(ended, ended)
    return last
  }
  return (key: string): Promise<T> => {
    const entry = going.get(key)
    if (!entry) return start(key)
    entry.next ??= new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, waitMs)
      const ended = () => {
        clearTimeout(timer)
        resolve()
      }
      entry.last.then(ended, ended)
    }).then(() => start(key))
    return entry.next
  }
}

export function openTurnFiles(deps: TurnFilesDeps) {
  const { machine, breathe = () => nextEventLoopTurn(), clock = () => performance.now() } = deps
  const watches = new WeakMap<Chat, Watch>()

  // Only ever reads, and agents work in these folders meanwhile, so it never takes their index's lock (READING_GIT).
  const git = async (root: string, args: string[]) => {
    const { code, stdout } = await machine.run('git', ['-C', root, ...args], { cwd: root, timeoutMs: GIT_TIMEOUT_MS, env: READING_GIT })
    if (code !== 0) throw new Error(`git ${args[0]} exited with code ${code}`)
    return stdout
  }
  // Agents that start or end turns in one folder together share a status. Each worktree is a folder of its own.
  const statusOf = sharedRuns(
    async (root): Promise<Status> => parsePorcelain(await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])),
    STATUS_WAIT_MS,
  )

  // The files a status names as they are now, as much of them as room holds. known: the same files as someone who shares
  // the status read them just now, so their text is read and kept once, not once for each agent.
  const dirtyOf = (root: string, status: Status, room: number, known?: Dirty) => {
    const dirty = new Map<string, DirtyFile>()
    for (const path of status.keys()) {
      const full = join(root, path)
      const sig = known?.get(path)?.sig ?? sigOf(full)
      const size = Number(sig.split(':')[0]) || 0
      const keep = size <= Math.min(room, MAX_FILE_BYTES)
      if (keep) room -= size
      dirty.set(path, { sig, ...(keep && { before: known?.get(path)?.before ?? readState(full) }) })
    }
    return { dirty, room }
  }
  const readOf = new WeakMap<Status, Dirty>()

  const snapshot = async (roots: FileRoot[]) => {
    const all = new Map<string, Dirty>()
    let room = MAX_SNAPSHOT_BYTES
    for (const root of roots.filter((r) => r.git)) {
      const status = await statusOf(root.path).catch(() => undefined)
      if (!status) continue
      const read = dirtyOf(root.path, status, room, readOf.get(status))
      if (!readOf.has(status)) readOf.set(status, read.dirty)
      room = read.room
      all.set(root.path, read.dirty)
    }
    return all
  }

  // How a file a command changed was before the turn: its saved state when it was already dirty, else what HEAD has. Only
  // its status code says it's new: git failing to answer (a timeout, a broken repo) says nothing about the file.
  const beforeOfCommand = async (root: string, path: string, was: DirtyFile | undefined, code: string): Promise<FileState | undefined> => {
    if (was) return was.before
    if (isNewCode(code)) return { absent: true }
    try {
      const size = Number((await git(root, ['cat-file', '-s', `HEAD:${path}`])).trim())
      if (size > MAX_FILE_BYTES) return { big: true }
      const text = await git(root, ['show', `HEAD:${path}`])
      return text.includes('\0') ? { binary: true } : { text }
    } catch {
      // A changed submodule is a folder: no file of its own, before or after.
      return isFolder(join(root, path)) ? { absent: true } : { unread: 'HEAD' }
    }
  }

  const rootOf = (watch: Watch, path: string) =>
    [...watch.roots].sort((a, b) => b.path.length - a.path.length).find((root) => path === root.path || path.startsWith(root.path + sep))

  // The row for a file: where it sits inside its folder, and the folder's name.
  const itemOf = (watch: Watch, { path, before, after, by }: Found): ChangeItem | undefined => {
    if (sameState(before, after)) return undefined
    const root = rootOf(watch, path)
    const label = root ? relative(root.path, path) : path
    const item: ChangeItem = {
      kind: 'file',
      label,
      path,
      ...(root && { folder: basename(root.folder) }),
      ...('absent' in before && { state: 'new' as const }),
      ...('absent' in after && { state: 'deleted' as const }),
      ...(by && { by }),
    }
    if ('binary' in before || 'binary' in after) return { ...item, binary: true }
    if ('big' in before || 'big' in after) return { ...item, big: true }
    return item
  }

  // How much each kept turn's copies take, by its folder's name: they never change once written, so each is measured
  // once a run, not again at the end of every turn (a long chat keeps thousands).
  const sizesOf = new WeakMap<Chat, Map<string, number>>()
  const measure = (path: string) => {
    try {
      return readdirSync(path).reduce((sum, file) => sum + statSync(join(path, file)).size, 0)
    } catch {
      return 0
    }
  }

  // Drops the oldest turns' copies until the chat keeps at most MAX_KEPT_BYTES.
  const prune = (chat: Chat) => {
    const dir = join(chat.dir, CHANGES_DIR)
    if (!existsSync(dir)) return
    const known = sizesOf.get(chat)
    const turns = new Map(readdirSync(dir).sort().map((name) => [name, known?.get(name) ?? measure(join(dir, name))]))
    let total = [...turns.values()].reduce((sum, size) => sum + size, 0)
    for (const [name, size] of turns) {
      if (total <= MAX_KEPT_BYTES) break
      rmSync(join(dir, name), { recursive: true, force: true })
      turns.delete(name)
      total -= size
    }
    sizesOf.set(chat, turns)
  }

  // Counts one turn's lines until COUNT_BUDGET_MS is spent, then gives no counts.
  const lineCounter = () => {
    let left = COUNT_BUDGET_MS
    return (before: string, after: string): LineDiff | undefined => {
      if (left <= 0) return undefined
      const started = clock()
      const counts = countLines(before, after)
      left -= clock() - started
      return counts
    }
  }

  // Makes a turn's rows one file at a time, each file's before and end copies written to chats/<id>/changes/<key>/.
  const rowMaker = (chat: Chat, watch: Watch, key: string) => {
    const items: ChangeItem[] = []
    const dir = join(chat.dir, CHANGES_DIR, key)
    const count = lineCounter()
    let room = MAX_KEPT_BYTES
    // Both of a file's copies or neither: one alone would show the file as new or deleted. A turn's copies past what a
    // chat keeps aren't written, as its diffs would then all be dropped; those files' diffs read as no longer kept.
    const keep = (n: number, before: string | undefined, after: string | undefined) => {
      const copies = Object.entries({ before, after }).flatMap(([end, text]) => (text === undefined ? [] : [{ end, bytes: Buffer.from(text) }]))
      const size = copies.reduce((sum, { bytes }) => sum + bytes.length, 0)
      if (size > room) return
      room -= size
      mkdirSync(dir, { recursive: true })
      for (const { end, bytes } of copies) writeFileSync(join(dir, `${n}.${end}`), bytes)
    }
    return {
      add(found: Found) {
        const item = itemOf(watch, found)
        if (!item) return
        if (!item.binary && !item.big && !('unread' in found.before) && !('unread' in found.after)) {
          const was = textOf(found.before)
          const is = textOf(found.after)
          Object.assign(item, count(was ?? '', is ?? ''))
          item.diff = items.length
          keep(item.diff, was, is)
        }
        items.push(item)
      },
      rows() {
        if (items.some((item) => item.diff !== undefined)) prune(chat)
        return items
      },
    }
  }

  const sizeOf = (state: FileState) => textOf(state)?.length ?? 0
  const ordinary = (found: Found[]) =>
    found.length <= AT_ONCE_FILES && found.reduce((sum, { before, after }) => sum + sizeOf(before) + sizeOf(after), 0) <= AT_ONCE_CHARS

  // The rows for a turn's changed files: at once for an ordinary turn, else with a breath between files. The chat can be
  // deleted meanwhile; then nothing more is written, so its folder isn't made again.
  const rowsOf = (chat: Chat, watch: Watch, key: string, found: Found[]): ChangeItem[] | Promise<ChangeItem[]> => {
    const rows = rowMaker(chat, watch, key)
    if (ordinary(found)) {
      for (const one of found) rows.add(one)
      return rows.rows()
    }
    return (async () => {
      for (const one of found) {
        await breathe()
        if (!existsSync(chat.dir)) return []
        rows.add(one)
      }
      return rows.rows()
    })()
  }

  return {
    // A session opened in roots: its git folders' status is taken now, before the agent can change anything.
    opened(chat: Chat, cwd: string, roots: FileRoot[]) {
      const kept = watches.get(chat)
      // A continued turn (an extension sent it on) keeps what its first session saw.
      if (kept) return void (kept.roots = roots)
      watches.set(chat, { roots, cwd, edited: new Map(), start: snapshot(roots).catch(() => new Map()) })
    },
    // An edit tool call is about to change path: its state before is kept, the first time in the turn.
    edit(chat: Chat, path: string) {
      const watch = watches.get(chat)
      if (!watch) return
      const full = isAbsolute(path) ? resolve(path) : resolve(watch.cwd, path)
      if (watch.edited.has(full) || watch.edited.size >= MAX_FILES) return
      watch.edited.set(full, readState(full))
    },
    // The turn ran a shell command: files it changed in git folders are found at the end.
    command(chat: Chat) {
      const watch = watches.get(chat)
      if (watch) watch.ranCommand = true
    },
    // The turn ended: its changed files, as rows, with copies kept in dir (chats/<id>/changes/<key>/).
    // Synchronous unless the turn ran a command in a git folder or changed a lot (rowsOf), so an ordinary turn with
    // nothing to ask git ends at once. Either way each edited file is read before this returns, not later.
    collect(chat: Chat, key: string): ChangeItem[] | Promise<ChangeItem[]> {
      const watch = watches.get(chat)
      watches.delete(chat)
      if (!watch) return []
      // How each edited file is now, read at once, as the turn ended.
      const edited: Found[] = [...watch.edited].map(([path, before]) => ({ path, before, after: readState(path) }))
      const gitRoots = watch.ranCommand ? watch.roots.filter((r) => r.git) : []
      if (!gitRoots.length) return rowsOf(chat, watch, key, edited)
      return (async () => {
        const found = [...edited]
        const start = await watch.start
        let looked = 0
        for (const root of gitRoots) {
          const was = start.get(root.path)
          if (!was) continue
          const now = await statusOf(root.path).catch(() => undefined)
          if (!now) continue
          for (const path of new Set([...now.keys(), ...was.keys()])) {
            if (++looked % LOOKED_AT_ONCE === 0) await breathe()
            const full = join(root.path, path)
            if (watch.edited.has(full) || LOCKFILES.has(basename(path)) || found.length >= MAX_FILES) continue
            const before = was.get(path)
            // Dirty before and after: changed only if it was written since.
            if (before && now.has(path) && before.sig === sigOf(full)) continue
            const state = await beforeOfCommand(root.path, path, before, now.get(path) ?? '')
            found.push({ path: full, before: state ?? { big: true }, after: readState(full), by: 'command' })
            await breathe()
          }
        }
        return rowsOf(chat, watch, key, found)
      })()
    },
    // A turn's file diff, from its kept copies; undefined once they're gone.
    patch(chat: Chat, key: string, diff: number, name: string): string | undefined {
      if (!/^[\w-]+$/.test(key) || !Number.isInteger(diff) || diff < 0) return undefined
      const dir = join(chat.dir, CHANGES_DIR, key)
      const side = (end: string) => {
        const path = join(dir, `${diff}.${end}`)
        return existsSync(path) ? readFileSync(path, 'utf8') : undefined
      }
      const before = side('before')
      const after = side('after')
      if (before === undefined && after === undefined) return undefined
      return unifiedPatch(name, before, after)
    },
  }
}

export type TurnFiles = ReturnType<typeof openTurnFiles>
