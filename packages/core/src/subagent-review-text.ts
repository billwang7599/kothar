// The words for a subagent's changes and their review: what its lead reads in the report and on the review card, and what
// a review did, as the space's note says it.
import { basename } from 'node:path'
import type { WorkerBranch } from './shared.ts'
import type { MergeResult } from './subagent-merge.ts'
import type { ReviewAction } from './worker-checkouts.ts'

/** One line per repo, as the lead reads it in a worker's report and the review card shows it. */
export function changesText(branch: Pick<WorkerBranch, 'repos' | 'changes'>) {
  return (branch.changes ?? []).map((c) => {
    const repo = branch.repos.find((r) => r.folder === c.folder)
    const parts = [
      `${c.files} file${c.files === 1 ? '' : 's'} changed (+${c.added} −${c.removed})`,
      `${c.commits} commit${c.commits === 1 ? '' : 's'}${c.head !== undefined || c.under ? ' of its own' : ''}`,
      ...(c.uncommitted ? [`${c.uncommitted} uncommitted`] : []),
    ]
    if (c.head !== undefined) {
      const pr = c.pr ? ` (PR #${c.pr})` : ''
      const under = c.under ? `, above ${c.under} other branch${c.under === 1 ? '' : 'es'} not yet in ${repo?.into ?? '?'}` : ''
      const unpushed = c.unpushed ? `, ${c.unpushed} commit${c.unpushed === 1 ? '' : 's'} not pushed` : ''
      const left = c.leftOnBranch ? `. ${c.leftOnBranch} commit${c.leftOnBranch === 1 ? '' : 's'} on ${repo?.branch ?? '?'} ${c.leftOnBranch === 1 ? 'is' : 'are'} found nowhere else` : ''
      return (
        `- ${c.folder}: ${parts.join(', ')}${unpushed}, on ${c.head}${pr}${under}. Its worktree moved off its own branch ` +
        `${repo?.branch ?? '?'}, so it goes in through that branch's review: Merge and Squash don't apply${left}`
      )
    }
    const under = c.under
      ? `. Its branch also holds ${c.under} other branch${c.under === 1 ? '' : 'es'}' work not yet in ${repo?.into ?? '?'}, so Merge and Squash refuse`
      : ''
    return `- ${c.folder}: ${parts.join(', ')}, on branch ${repo?.branch ?? '?'} (into ${repo?.into ?? '?'})${under}`
  })
}

const ACTION_DONE: Record<ReviewAction, string> = { merge: 'Merged', squash: 'Squashed', discard: 'Discarded', keep: 'Kept', done: 'Done' }

/** What a review did, as the space's note and the lead's tool result say it. */
export function reviewText(name: string, action: ReviewAction, into: string[], result?: MergeResult, stayed: string[] = []) {
  if (action === 'discard') return `Discarded subagent "${name}"'s changes, with its worktrees and branches.`
  if (action === 'keep') return `Kept subagent "${name}"'s branches as they are, for later.`
  if (action === 'done') {
    const kept = stayed.length ? ` Commits found nowhere else stay on ${stayed.join(', ')}.` : ''
    return `Removed subagent "${name}"'s copy. The work it sent for review stays where it sent it.${kept}`
  }
  const lines: string[] = []
  // Folders by name: their paths are in the Changes tab, and a note is read at a glance.
  const names = (folders: string[]) => folders.map((f) => basename(f)).join(', ')
  if (result?.merged.length) {
    lines.push(`${ACTION_DONE[action]} subagent "${name}"'s changes into ${[...new Set(into)].join(', ')} (${names(result.merged)}).`)
  }
  if (result?.unchanged.length) lines.push(`Nothing new to merge in ${names(result.unchanged)}.`)
  for (const { folder, files } of result?.conflicts ?? []) {
    lines.push(`${basename(folder)} conflicts, so it was left as it was (the merge undone), its branch waiting: ${files.join(', ')}.`)
  }
  return lines.join('\n') || `Nothing to merge from subagent "${name}".`
}
