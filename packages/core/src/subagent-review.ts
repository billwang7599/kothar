// Subagent review: a subagent's own checkouts (worker-checkouts.ts) as the core wires them, and the review of what it
// changed once it's gone (Merge, Squash, Discard, Keep or Done), for the lead's tool and the user's card alike. A
// factory like its neighbours: core.ts hands it the chats and the few core calls it needs.
import { randomBytes } from 'node:crypto'
import type { Chat } from './chat.ts'
import type { Checkout, GitAccess } from './checkouts.ts'
import { gitModeOf } from './folder-modes.ts'
import { changesSummary, subagentName, type ChatEntry, type ChatInfo, type CoreMessage, type GitMode, type Machine, type Worktree } from './shared.ts'
import type { openTurns } from './turn.ts'
import { messageOf } from './util.ts'
import {
  changesText,
  hasChanges,
  openWorkerCheckouts,
  reviewText,
  totalsOf,
  workerWorkDirOf,
  type MergeResult,
  type ReviewAction,
} from './worker-checkouts.ts'

// How long gh may take to say which pull request a worker's branch is up for.
const GH_TIMEOUT_MS = 15_000

export type SubagentReviewDeps = {
  machine: Machine
  now: () => Date
  chats: ReadonlyMap<string, Chat>
  // Whether chat is still one of the core's chats (not removed since).
  current: (chat: Chat) => boolean
  chainOf: (chat: Chat) => Chat[]
  // Settings → Agents › Subagents' git mode, read when a checkout is made.
  gitMode: () => GitMode | undefined
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  append: (chat: Chat, entry: ChatEntry) => void
  broadcast: (message: CoreMessage) => void
  requestPermission: ReturnType<typeof openTurns>['requestPermission']
  // The space's own checkouts (checkouts.ts).
  spaceCheckoutOf: (space: Chat, folder: string, workDir: string, sandboxed: boolean) => Promise<Checkout>
  gitAccess: (folder: string, workDir: string) => Promise<GitAccess>
  removeSpaceWorkDir: (chat: Chat) => Promise<void>
}

export function openSubagentReview(deps: SubagentReviewDeps) {
  const { machine, now, chats, current, chainOf, gitMode, updateChat, append, broadcast, requestPermission } = deps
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
  // its own made from it, with the space's setup script run in it once it's made. In a folder edited in place the
  // worker's is made from the folder itself (its last commit), and nothing is checked out for the space. Its sandbox
  // may not move the branch of the space's checkout (or the folder's) or any other worker's.
  const checkoutOf = async (space: Chat, folder: string, workDir: string, sandboxed: boolean, chat?: Chat): Promise<Checkout> => {
    if (!chat || !ownsCheckouts(chat) || space.info.extension) return spaceCheckoutOf(space, folder, workDir, sandboxed)
    const inPlace = gitModeOf(chainOf(chat).map((c) => c.info).reverse(), folder, gitMode()) === 'folder'
    const from = inPlace ? await inPlaceCheckout(folder) : (await spaceCheckoutOf(space, folder, workDir, false)).worktree
    const own = workerWorkDirOf(workDir, chat.info.id)
    const { worktree, made } = await workerCheckouts.checkoutOf(space, chat, folder, from, own, inPlace)
    const script = space.info.setupScript?.trim()
    if (made && script) {
      append(chat, { at: now().toISOString(), type: 'extension.note', text: `Running the space's setup script in ${worktree.path}…` })
      const { ok, code, output } = await workerCheckouts.runSetup(script, worktree.path)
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

  // A chat goes: a space takes its workers' worktrees with it (their leftovers committed first), and a worker's own
  // branches wait on its space for review, or go when it changed nothing.
  const removeWorkDir = async (chat: Chat) => {
    if (chat.info.worker) {
      const space = ownsCheckouts(chat) ? spaceOfWorker(chat) : undefined
      if (space) await workerCheckouts.settle(space, chat.info.id)
      return
    }
    await workerCheckouts.removeAll(chat).catch((error) => broadcast({ type: 'error', message: messageOf(error) }))
    await removeSpaceWorkDir(chat)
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

  // Review of a worker's changes once it's gone: Merge or Squash into the space's branches, Discard, or Keep. The note
  // in the space's chat says what happened; the text is returned too, for the lead's tool. One at a time per worker.
  const reviewing = new Set<string>()
  const reviewWorker = async (space: Chat, workerId: string, action: ReviewAction) => {
    const entry = space.info.workerBranches?.[workerId]
    if (!entry) throw new Error('That subagent has no changes waiting for review')
    if (reviewing.has(workerId)) throw new Error(`Subagent "${entry.name}"'s changes are already being reviewed`)
    reviewing.add(workerId)
    try {
      const into = entry.repos.map((r) => r.into)
      let result: MergeResult | undefined
      if (action === 'merge' || action === 'squash') result = await workerCheckouts.merge(space, workerId, action)
      else if (action === 'discard') await workerCheckouts.discard(space, workerId)
      else if (action === 'done') await workerCheckouts.done(space, workerId)
      else workerCheckouts.keep(space, workerId)
      const branches = result?.into?.length ? result.into : into
      const text = reviewText(subagentName(entry.name).name, action, branches, result)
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
  // user says so on a card only they, or Allow all (turn.ts), can answer.
  const reviewWorkerFor = async (caller: Chat, workerId: string, action: ReviewAction) => {
    const space = chainOf(caller)[0]!
    const entry = space.info.workerBranches?.[workerId]
    if (!entry) throw new Error(`No subagent "${workerId}" has changes waiting for review in this space`)
    if (entry.state === 'working') throw new Error(`Subagent "${entry.name}" is still running`)
    if (action !== 'keep' && action !== 'done') {
      const verb = { merge: 'Merge', squash: 'Squash', discard: 'Discard' }[action]
      const { uncommitted } = totalsOf(entry.changes)
      const lines = changesText(entry)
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

  // Workers whose branches were still `working` when Kothar last stopped (loadAll has run) are gone now, or will be:
  // their changes wait for review.
  // Those waiting already are counted again, one at a time in the background, since a count saved before only a
  // worker's own work was counted may hold everything under it (and show Merge where Done belongs).
  // settleLeftovers runs once loadAll has, and recountWaiting after the git-mode migration has started, in that order.
  const recount: [Chat, string][] = []
  const settleLeftovers = () => {
    for (const space of [...chats.values()]) {
      for (const [id, entry] of Object.entries(space.info.workerBranches ?? {})) {
        if (entry.state === 'working' && !chats.has(id)) {
          workerCheckouts.settle(space, id).catch((error) => console.error(`Kothar couldn't settle subagent ${id}'s branches:`, error))
        } else if (entry.state !== 'working') recount.push([space, id])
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

  return { checkoutOf, removeWorkDir, workerChanges, reviewWorker, reviewWorkerFor, settleLeftovers, recountWaiting }
}
