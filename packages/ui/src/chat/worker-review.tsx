// Review of a worker's changes, under its report: that they wait for your review, what it changed in plain words (its
// own work only, changeSummary), and what can be done with it. Work on its own branch: Merge, Squash, Keep or Discard.
// Work it sent for review on a branch of its own goes in through that review, so it offers Done (its copy goes) instead
// of Merge and Squash, and a branch that also holds others' work offers neither. The core keeps the branches on the
// space (ChatInfo.workerBranches) and says what each action did in a note in the chat; once it's dealt with, the bar
// goes.
import { useEffect, useState } from 'react'
import { changesSummary, type ClientMessage, type WorkerBranch } from '@kothar/core/shared'
import { Button } from '../controls.tsx'

type Action = 'merge' | 'squash' | 'discard' | 'keep' | 'done'
// How long a button stays busy without an answer: an error comes as a message of its own, not a change to the bar.
const BUSY_MS = 8000

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function totalsOf(branch: WorkerBranch) {
  const sum = { files: 0, added: 0, removed: 0, commits: 0, uncommitted: 0 }
  for (const c of branch.changes ?? []) {
    sum.files += c.files
    sum.added += c.added
    sum.removed += c.removed
    sum.commits += c.commits
    sum.uncommitted += c.uncommitted
  }
  return sum
}

type Props = { spaceId: string; workerId: string; branch: WorkerBranch; connected: boolean; send: (m: ClientMessage) => void }

export function WorkerReview({ spaceId, workerId, branch, connected, send }: Props) {
  const [busy, setBusy] = useState<Action>()
  const [confirming, setConfirming] = useState(false)
  // A fresh entry from the core (a conflict saved, Keep) ends the wait.
  const [seen, setSeen] = useState(branch)
  if (seen !== branch) {
    setSeen(branch)
    setBusy(undefined)
  }
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setBusy(undefined), BUSY_MS)
    return () => clearTimeout(timer)
  }, [busy])
  if (branch.state === 'working') return null
  const t = totalsOf(branch)
  const changes = branch.changes ?? []
  // Sent for review on a branch of its own (Done, not Merge), or holding others' work too (neither).
  const sent = changes.some((c) => c.head !== undefined)
  const mixed = !sent && changes.some((c) => c.under)
  // Done waits while its copy holds work found nowhere else; the summary says what.
  const holding = t.uncommitted > 0 || changes.some((c) => c.unpushed)
  const left = changes.reduce((sum, c) => sum + (c.leftOnBranch ?? 0), 0)
  const act = (action: Action) => {
    setConfirming(false)
    setBusy(action)
    send({ type: 'worker.review', chatId: spaceId, workerId, action })
  }
  const disabled = !connected || busy !== undefined
  const button = (action: Action, label: string, variant: 'default' | 'ghost' | 'danger' = 'ghost', off = false) => (
    <Button size="small" variant={variant} disabled={disabled || off} onClick={() => (action === 'discard' ? setConfirming(true) : act(action))}>
      {busy === action ? `${label}…` : label}
    </Button>
  )
  return (
    <div role="group" aria-label={`${branch.name}’s changes, ${branch.state === 'kept' ? 'kept for later' : 'waiting for your review'}`} className="flex flex-wrap items-center gap-x-8 gap-y-4 text-sm" data-worker-review>
      <span className="text-muted" data-worker-changes>
        {branch.state === 'kept' ? 'Kept for later: ' : 'Waiting for your review: '}
        {changesSummary(branch.changes).join(' ')}
      </span>
      {confirming ? (
        <span className="flex items-center gap-6">
          <span className="text-red">
            {sent ? 'Discard its worktree' : `Discard ${plural(t.files, 'file')}`}
            {t.uncommitted > 0 && `, ${t.uncommitted} not committed`}{left > 0 && `, with ${plural(left, 'commit')} found nowhere else`}?{sent && ' What it sent for review stays.'}
          </span>
          <Button size="small" variant="danger" disabled={disabled} onClick={() => act('discard')}>
            Discard
          </Button>
          <Button size="small" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </span>
      ) : (
        <span className="flex items-center gap-4">
          {sent ? (
            button('done', 'Done, remove its worktree', 'default', holding)
          ) : (
            !mixed && (
              <>
                {button('merge', 'Merge', 'default')}
                {button('squash', 'Squash')}
              </>
            )
          )}
          {branch.state !== 'kept' && button('keep', 'Keep')}
          {button('discard', 'Discard…')}
        </span>
      )}
    </div>
  )
}
