// What no sandboxed command may read, whatever its sandbox: the main folder's private folder (private-folder.ts: the
// kothar CLI's token, which drives the core with no Origin and so could change an agent's own permissions to Allow all),
// sessions' keys (session-keys.ts), what extensions keep (extension-secrets.ts) and what a host names (the desktop app's
// own folder). A sandbox otherwise lets reads through everywhere, as engines need them.
//
// This is the only list. machine.ts sandboxed() reads it once and hands it to whichever platform's sandbox it plans, so
// neither can be forgotten: macOS denies each path by name; Linux, which can only mount over what's there, hides the
// folder a path is in or the folder itself (bwrap.ts).

/**
 * A file or folder kept from sandboxes, there yet or not. folder: a folder Kothar or its host makes once and never
 * deletes while agents run, so Linux can cover it as it is; without it, the path may be deleted, replaced or made at any
 * time, and Linux covers the folder around it.
 */
export type Kept = { path: string; folder?: true }

const kept = new Set<Kept>()
const lists = new Set<() => Kept[]>()

/** Keeps a path, a file or a folder with everything in it, from every sandbox started from now on. Returns its undo. */
export function keepFromSandbox(path: string, options: { folder?: true } = {}) {
  const entry: Kept = { path, ...options }
  kept.add(entry)
  return () => void kept.delete(entry)
}

/**
 * Keeps every path list() names when a sandbox starts from it, as keepFromSandbox does: what extensions keep changes as
 * they're installed and removed. Returns its undo.
 */
export function keepListFromSandbox(list: () => Kept[]) {
  lists.add(list)
  return () => void lists.delete(list)
}

/** Everything kept from a sandbox started now, each path once. */
export const keptPaths = (): Kept[] => [...new Map([...kept, ...[...lists].flatMap((list) => list())].map((entry) => [entry.path, entry])).values()]
