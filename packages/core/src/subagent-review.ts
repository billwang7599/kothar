// Subagent review: a subagent's own checkouts (worker-checkouts.ts) as the core wires them, and the review of what it
// changed once it's gone (Merge, Squash, Discard, Keep or Done), for the lead's tool and the user's card alike. A
// factory like its neighbours: core.ts hands it the chats and the few core calls it needs.
import { randomBytes } from 'node:crypto'
import type { Chat } from './chat.ts'
import type { Checkout, GitAccess } from './checkouts.ts'
import { gitModeOf } from './folder-modes.ts'
import { changesSummary, subagentName, type ChatEntry, type ChatInfo, type CoreMessage, type GitMode, type Machine, type WorkerBranch, type Worktree } from './shared.ts'
import { hasChanges, totalsOf } from './subagent-changes.ts'
import type { MergeResult } from './subagent-merge.ts'
import { changesText, reviewText } from './subagent-review-text.ts'
import type { openTurns } from './turn.ts'
import { messageOf } from './util.ts'
import { openWorkerCheckouts, workerWorkDirOf, type ReviewAction } from './worker-checkouts.ts'
import { leftBehindText, type LeftBehind } from './worktree-removal.ts'

// How long gh may take to say which pull request a worker's branch is up for.
const GH_TIMEOUT_MS = 15_000

export type SubagentReviewDeps = {
  machine: Machine
  now: () => Date
  chats: ReadonlyMap<string, Chat>
  // Whether chat is still one of the core's chats (not removed since).
  current: (chat: Chat) => boolean
  chainOf: (chat: Chat) => Chat[]
  childrenOf: (chat: Chat) => Chat[]
  // Settings → Agents › Subagents' git mode, read when a checkout is made.
  gitMode: () => GitMode | undefined
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  append: (chat: Chat, entry: ChatEntry) => void
  broadcast: (message: CoreMessage) => void
  requestPermission: ReturnType<typeof openTurns>['requestPermission']
  // The space's own checkouts (checkouts.ts).
  spaceCheckoutOf: (space: Chat, folder: string, workDir: string, sandboxed: boolean) => Promise<Checkout>
  gitAccess: (folder: string, workDir: string) => Promise<GitAccess>
  removeSpaceWorkDir: (chat: Chat, keepFolder: boolean) => Promise<LeftBehind[]>
}

export function openSubagentReview(deps: SubagentReviewDeps) {
  const { machine, now, chats, current, chainOf, childrenOf, gitMode, updateChat, append, broadcast, requestPermission } = deps
  const { spaceCheckoutOf, gitAccess, removeSpaceWorkDir } = deps

  // Workers' own checkouts (worker-checkouts.ts): kept on their space, since a worker goes once it reports.
  const workerCheckouts = openWorkerCheckouts<Chat>({
    machine,
    now,
    saveBranches: (space, workerBranches) => {
      if (current(space)) updateChat(space, { workerBranches })
    },
    // A worker that sent its work for review: its pull request, when gh is there and signed in. Offline, or without
    // gh, its own work is counted from git alone.
    pullRequestOf: async (path, branch) => {
      const { code, stdout } = await machine.run('gh', ['pr', 'view', branch, '--json', 'number,title,baseRefName'], { cwd: path, timeoutMs: GH_TIMEOUT_MS })
      if (code !== 0) return undefined
      const { number, title, baseRefName } = JSON.parse(stdout) as { number: number; title: string; baseRefName: string }
      return { base: baseRefName, title, number }
    },
  })
  const ownsCheckouts = (chat: Chat) => !!chat.info.worker && chat.info.checkout === 'own'
  // The space a worker's branches are kept on, while it's still there (not mid-delete with it).
  const spaceOfWorker = (chat: Chat) => {
    let at: Chat | undefined = chat
    while (at?.info.parentId !== undefined) at = chats.get(at.info.parentId)
    return at && at !== chat && !at.info.extension ? at : undefined
  }

  // The folder itself as the space's checkout, for a git folder edited in place: the branch it has checked out now.
  const inPlaceCheckout = async (folder: string): Promise<Worktree> => {
    const { code, stdout } = await machine.run('git', ['-C', folder, 'rev-parse', '--abbrev-ref', 'HEAD'], { cwd: folder })
    const branch = code === 0 ? stdout.trim() : 'HEAD'
    return { path: folder, branch }
  }

  // A git folder checked out for a turn: the space's checkout, or for a worker with its own checkouts a worktree of
  // its own made from it, with the space's setup script run there first, until it succeeds. In a folder edited in place the
  // worker's is made from the folder itself (its last commit), and nothing is checked out for the space. Its sandbox
  // may not move the branch of the space's checkout (or the folder's) or any other worker's. stop ends the script.
  const checkoutOf = async (space: Chat, folder: string, workDir: string, sandboxed: boolean, chat?: Chat, stop?: AbortSignal): Promise<Checkout> => {
    if (!chat || !ownsCheckouts(chat) || space.info.extension) return spaceCheckoutOf(space, folder, workDir, sandboxed)
    const inPlace = gitModeOf(chainOf(chat).map((c) => c.info).reverse(), folder, gitMode()) === 'folder'
    const from = inPlace ? await inPlaceCheckout(folder) : (await spaceCheckoutOf(space, folder, workDir, false)).worktree
    const own = workerWorkDirOf(workDir, chat.info.id)
    const { worktree, needsSetup } = await workerCheckouts.checkoutOf(space, chat, folder, from, own, inPlace)
    const script = space.info.setupScript?.trim()
    if (needsSetup && script) {
      stop?.throwIfAborted()
      append(chat, { at: now().toISOString(), type: 'extension.note', text: `Running the space's setup script in ${worktree.path}…` })
      const { ok, code, output } = await workerCheckouts.runSetup(space, chat.info.id, folder, script, stop)
      // Stopped, not failed: the chat has ended its turn, and may be gone with its log.
      stop?.throwIfAborted()
      const shown = output ? `\n\n\`\`\`\n${output}\n\`\`\`` : ''
      append(chat, {
        at: now().toISOString(),
        type: 'extension.note',
        text: `${ok ? 'Setup script done' : `Setup script failed (exit ${code})`} in ${worktree.path}${shown}`,
      })
      if (!ok) throw new Error(`The space's setup script failed in ${worktree.path} (exit ${code})${output ? `: ${output.slice(-500)}` : ''}`)
    }
    const access = sandboxed ? await gitAccess(folder, own) : { writable: [], readOnly: [] }
    return { folder, worktree, ...access, own: true }
  }

  // A chat goes: a space takes its workers' worktrees and its own with it (what's uncommitted there committed first; what
  // can't be stays on disk, and the user is told where), and a worker's own branches wait on its space for review, or go
  // when it changed nothing.
  const removeWorkDir = async (chat: Chat) => {
    if (chat.info.worker) {
      const space = ownsCheckouts(chat) ? spaceOfWorker(chat) : undefined
      if (space) await workerCheckouts.settle(space, chat.info.id)
      return
    }
    const left = await workerCheckouts.removeAll(chat).catch((error): LeftBehind[] => [{ path: chat.info.workDir ?? '', why: messageOf(error) }])
    left.push(...(await removeSpaceWorkDir(chat, left.length > 0)))
    if (left.length) broadcast({ type: 'error', message: leftBehindText(chat.info.name, left) })
  }

  // A worker with its own checkouts reports: what it changed there, as lines for its lead and in plain words for the
  // user. Undefined at once for a worker with none made (no git folders, or sharing the space's), so its report goes
  // out as it always did.
  const workerChanges = (chat: Chat) => {
    const space = ownsCheckouts(chat) ? spaceOfWorker(chat) : undefined
    if (!space?.info.workerBranches?.[chat.info.id]) return undefined
    return workerCheckouts
      .summarize(space, chat.info.id)
      .then((entry) => (entry && hasChanges(entry.changes) ? { changes: changesText(entry), summary: changesSummary(entry.changes) } : undefined))
  }

  // Whether a worker is really at work, by its chat rather than by what its entry was last saved as: in a turn, held by
  // an extension, or waiting on a subagent of its own that is. One a restart cut off is still a chat, but isn't. queued:
  // counting one with a message waiting, which starts by itself.
  const atWork = (chat: Chat | undefined, queued: boolean): boolean =>
    !!chat &&
    (chat.status !== 'idle' ||
      !!chat.session ||
      !!chat.held ||
      !!chat.finishing ||
      !!chat.ending ||
      (queued && chat.queue.length > 0) ||
      (!!chat.awaitingChildren && childrenOf(chat).some((c) => atWork(c, true))))

  // A worker that stays though nothing will run it: its changes wait for review meanwhile, as an ended one's do.
  const settleIdle = (chat: Chat) => {
    const space = ownsCheckouts(chat) ? spaceOfWorker(chat) : undefined
    if (!space || atWork(chat, true)) return
    const { id } = chat.info
    workerCheckouts.settle(space, id, () => atWork(chats.get(id), true)).catch((error) => couldntSettle(id, error))
  }
  const couldntSettle = (id: string, error: unknown) => console.error(`Kothar couldn't settle subagent ${id}'s branches:`, error)

  // The entry a review acts on. Refused while the worker is at work; one still saved as `working` though it isn't is
  // settled first, and undefined when that found nothing to review.
  const reviewable = async (space: Chat, workerId: string, entry: WorkerBranch) => {
    const running = () => atWork(chats.get(workerId), false)
    const settled = !running() && entry.state === 'working' ? await workerCheckouts.settle(space, workerId, running) : entry
    if (running() || settled?.state === 'working') {
      throw new Error(`Subagent "${entry.name}" is still running. Stop it first, or wait for its report`)
    }
    return settled
  }
  const nothingToReview = (entry: WorkerBranch) =>
    `Subagent "${subagentName(entry.name).name}" left nothing to review here, so its worktree is gone.`

  // Review of a worker's changes once it's gone: Merge or Squash into the space's branches, Discard, or Keep. The note
  // in the space's chat says what happened; the text is returned too, for the lead's tool. One at a time per worker.
  const reviewing = new Set<string>()
  const reviewWorker = async (space: Chat, workerId: string, action: ReviewAction) => {
    const saved = space.info.workerBranches?.[workerId]
    if (!saved) throw new Error('That subagent has no changes waiting for review')
    if (reviewing.has(workerId)) throw new Error(`Subagent "${saved.name}"'s changes are already being reviewed`)
    reviewing.add(workerId)
    try {
      const entry = await reviewable(space, workerId, saved)
      if (!entry) {
        const text = nothingToReview(saved)
        append(space, { at: now().toISOString(), type: 'extension.note', text })
        return text
      }
      const into = entry.repos.map((r) => r.into)
      let result: MergeResult | undefined
      let stayed: string[] | undefined
      if (action === 'merge' || action === 'squash') result = await workerCheckouts.merge(space, workerId, action)
      else if (action === 'discard') await workerCheckouts.discard(space, workerId)
      else if (action === 'done') stayed = await workerCheckouts.done(space, workerId)
      else workerCheckouts.keep(space, workerId)
      const branches = result?.into?.length ? result.into : into
      const text = reviewText(subagentName(entry.name).name, action, branches, result, stayed)
      // Its report then says what became of its changes: merged or squashed only when something went in.
      const reviewed =
        action === 'discard'
          ? { worker: workerId, action }
          : (action === 'merge' || action === 'squash') && result?.merged.length
            ? { worker: workerId, action, into: [...new Set(branches)] }
            : undefined
      append(space, { at: now().toISOString(), type: 'extension.note', text, ...(reviewed && { reviewed }) })
      return text
    } finally {
      reviewing.delete(workerId)
    }
  }

  // The lead's review_subagent: Keep and Done at once (Done refuses while anything would be lost), anything else once the
  // user says so on a card only they, or Allow all (turn-asks.ts), can answer.
  const reviewWorkerFor = async (caller: Chat, workerId: string, action: ReviewAction) => {
    const space = chainOf(caller)[0]!
    const saved = space.info.workerBranches?.[workerId]
    if (!saved) throw new Error(`No subagent "${workerId}" has changes waiting for review in this space`)
    const entry = await reviewable(space, workerId, saved)
    if (!entry) return nothingToReview(saved)
    if (action !== 'keep' && action !== 'done') {
      const verb = { merge: 'Merge', squash: 'Squash', discard: 'Discard' }[action]
      const { uncommitted } = totalsOf(entry.changes)
      const lines = changesText(entry)
      if (!entry.changes) lines.push("Its changes couldn't be counted, so there may be some that aren't listed here.")
      if (action === 'discard' && uncommitted) lines.push(`Its ${uncommitted} uncommitted change${uncommitted === 1 ? '' : 's'} go too.`)
      const { allow } = await requestPermission(
        caller,
        {
          name: `${verb} subagent "${entry.name}"'s changes`,
          summary: lines.join('\n'),
          kind: 'other',
          input: { workerId, action },
          buttons: { allow: verb, deny: 'Cancel', ...(action === 'discard' && { danger: true }) },
        },
        true,
        { userOnly: true, requestId: `review-${randomBytes(6).toString('hex')}` },
      )
      if (!allow) return `The user said no: subagent "${entry.name}"'s changes stay as they are, waiting for review.`
    }
    return reviewWorker(space, workerId, action)
  }

  // Workers whose branches were still `working` when Kothar last stopped (loadAll has run) don't run now: their changes
  // wait for review. That includes one that was cut off, whose chat is kept so it can be carried on; only one about to
  // run by itself (a message queued, an extension's hold) is left as it is.
  // Those waiting already are counted again, one at a time in the background, since a count saved before only a
  // worker's own work was counted may hold everything under it (and show Merge where Done belongs).
  // settleLeftovers runs once loadAll has, and recountWaiting after the git-mode migration has started, in that order.
  const recount: [Chat, string][] = []
  const settleLeftovers = () => {
    for (const space of [...chats.values()]) {
      for (const [id, entry] of Object.entries(space.info.workerBranches ?? {})) {
        if (entry.state !== 'working') recount.push([space, id])
        else if (!atWork(chats.get(id), true)) {
          workerCheckouts.settle(space, id, () => atWork(chats.get(id), true)).catch((error) => couldntSettle(id, error))
        }
      }
    }
  }
  const recountWaiting = () => {
    void (async () => {
      for (const [space, id] of recount) {
        if (!current(space) || reviewing.has(id)) continue
        await workerCheckouts.summarize(space, id).catch(() => undefined)
      }
    })()
  }

  return { checkoutOf, removeWorkDir, workerChanges, reviewWorker, reviewWorkerFor, settleIdle, settleLeftovers, recountWaiting }
}
