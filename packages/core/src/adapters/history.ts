// Where an engine has worked lately, from its own session history: what Adapter.userSetup's recentFolders reads for Import
// projects. Each adapter names its history's folder and layout; this runs one small shell script through the Machine
// (so it works the same on a remote box) that takes only each session's working folder (its "cwd" field) and when its
// file last changed. Nothing else in the files is read or kept: no prompts, no replies.
import type { Machine, RecentFolder } from '../shared.ts'

// A "cwd" string in a JSON line, escapes and all; parsed as JSON below, so the path comes back exact.
const CWD = `"cwd": ?"([^"\\\\]|\\\\.)*"`

// One folder per project, holding that project's sessions as .jsonl files (Claude Code, pi): the newest file of each.
const PER_PROJECT = `
for d in "$1"/*/; do
  f=$(ls -t "$d" 2>/dev/null | grep '\\.jsonl$' | head -n 1)
  [ -n "$f" ] || continue
  c=$(grep -m 1 -o -E '${CWD}' "$d$f" 2>/dev/null | head -n 1)
  [ -n "$c" ] && printf '%s\\t%s\\n' "$(date -r "$d$f" +%s)" "$c"
done
true`

// Session files anywhere below, named so the newest sort last (Codex's sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl):
// the newest $2 of them, each one's first line only.
const NEWEST_FILES = `
find "$1" -type f -name "$3" 2>/dev/null | sort -r | head -n "$2" | while IFS= read -r f; do
  c=$(head -n 1 "$f" | grep -o -E '${CWD}' | head -n 1)
  [ -n "$c" ] && printf '%s\\t%s\\n' "$(date -r "$f" +%s)" "$c"
done
true`

export const HISTORY_TIMEOUT_MS = 10_000
// Codex keeps a file per session: only this many of the newest are looked at.
export const NEWEST_SESSIONS = 400

export type HistoryLayout = { root: string } & ({ kind: 'perProject' } | { kind: 'newestFiles'; pattern: string })

/** The working folders an engine's history records (UserSetup.recentFolders), newest first, one entry per folder at its latest time. */
export async function recentFoldersIn(machine: Machine, layout: HistoryLayout): Promise<RecentFolder[]> {
  const args =
    layout.kind === 'perProject'
      ? ['-c', PER_PROJECT, 'kothar-history', layout.root]
      : ['-c', NEWEST_FILES, 'kothar-history', layout.root, String(NEWEST_SESSIONS), layout.pattern]
  const result = await machine.run('/bin/sh', args, { cwd: '/', timeoutMs: HISTORY_TIMEOUT_MS }).catch(() => null)
  return result ? parseHistoryLines(result.stdout) : []
}

/** The script's lines (seconds, a tab, then `"cwd":"…"`), newest first and one per folder; garbled lines are skipped. */
export function parseHistoryLines(stdout: string): RecentFolder[] {
  const latest = new Map<string, number>()
  for (const line of stdout.split('\n')) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const seconds = Number(line.slice(0, tab))
    const path = cwdOf(line.slice(tab + 1))
    if (!Number.isFinite(seconds) || seconds <= 0 || !path?.startsWith('/')) continue
    const folder = path.length > 1 ? path.replace(/\/+$/, '') : path
    latest.set(folder, Math.max(latest.get(folder) ?? 0, seconds))
  }
  return [...latest]
    .sort((a, b) => b[1] - a[1])
    .map(([path, seconds]) => ({ path, at: new Date(seconds * 1000).toISOString() }))
}

const cwdOf = (field: string) => {
  try {
    const value: unknown = JSON.parse(`{${field}}`).cwd
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}
