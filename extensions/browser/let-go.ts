// Lets go of the tabs nobody is using, so Chrome's "Kothar started debugging this browser" bar, there while the Kothar
// extension is attached to any tab, shows only while an agent is browsing. LET_GO_MS after the last call on a tab ended,
// Kothar detaches from it: it stays open, its chat's, and its page as it was. The next call takes it up again first.
//
// Detached, Chrome forgets what Kothar set on the tab and tells it nothing. Taken up again, the tab is set up as a new
// one is (Pages.prepare), its page's refs go on if it still shows the same document, and its console and requests go on
// with what they missed (recording.ts). What couldn't be brought back keeps the tab attached (kept, below).
import { createCdpLeft, type CdpLeft } from './cdp-leaves.ts'
import type { CdpClient, Page, Pages } from './client.ts'
import type { Quiet } from './quiet.ts'
import { clockOf, recordAgain } from './recording.ts'
import { LET_GO, TAKE_UP } from './relay.ts'
import type { FrameNode } from './snapshot.ts'
import { docKey, newDocument, type Tab, tabOf } from './tab-connections.ts'

// As Claude's own extension does.
export const LET_GO_MS = 20_000

// Each document a tab shows, its own first, by its frame: the session it's reached through and its loader, new with each document.
type Documents = Map<string, { session: string; loader?: string }>
// chats: those with a call going on the tab. turns: those whose turn needs the tab kept (keepForTurn). was: what the tab
// showed as Kothar let go of it, and its page's clock then.
type Hold = { sessionId: string; chats: Set<string>; turns: Set<string>; left: CdpLeft; was?: { documents: Documents; clock: number }; timer?: ReturnType<typeof setTimeout>; going?: Promise<void>; coming?: Promise<void> }

export type LetGoOptions = { client: CdpClient; pages: Pages; quiet: Quiet; tabs: Map<string, Tab>; ms?: number }

export function createLetGo({ client, pages, quiet, tabs, ms = LET_GO_MS }: LetGoOptions) {
  const holds = new Map<string, Hold>()
  const holdOf = (page: Page) => {
    let hold = holds.get(page.targetId)
    if (!hold) holds.set(page.targetId, (hold = { sessionId: page.sessionId, chats: new Set(), turns: new Set(), left: createCdpLeft() }))
    return hold
  }

  type Tree = { session: string; frameTree?: FrameNode }
  const treeOf = async (session: string): Promise<Tree> => ({ session, frameTree: (await client.send<{ frameTree?: FrameNode }>('Page.getFrameTree', {}, session)).frameTree })
  // The tab's own frame tree, then that of each cross-site frame in it; one that went meanwhile has nothing to say.
  const frameTrees = async (page: Page, own = treeOf(page.sessionId)) => [await own, ...(await Promise.all([...page.children.values()].map((session) => treeOf(session).catch(() => ({ session })))))]
  const documentsIn = (trees: Tree[]) => {
    const documents: Documents = new Map()
    const add = (session: string, { frame, childFrames }: FrameNode) => {
      documents.set(frame.id, { session, ...(frame.loaderId !== undefined && { loader: frame.loaderId }) })
      childFrames?.forEach((child) => add(session, child))
    }
    for (const { session, frameTree } of trees) if (frameTree) add(session, frameTree)
    return documents
  }

  // Why the tab stays attached though no call is going on it. Each of these ends with something that looks again: an event
  // (below), the download, the turn, or the next call.
  const kept = (page: Page, hold: Hold) => {
    const saving = quiet.saving(page.sessionId)
    if (saving) void saving.then(() => rest(page))
    // A dialog only this attachment can answer; a page still on its way, which may turn out a download to take; a page of
    // this computer, held to its files only while attached (local-files.ts).
    return !!saving || !!page.dialog || page.arriving !== undefined || pages.isLocal(page) || hold.left.set || hold.turns.size > 0
  }

  // Nobody is on the tab from now: it's let go of in a while.
  const rest = (page: Page) => {
    const hold = holdOf(page)
    clearTimeout(hold.timer)
    hold.timer = undefined
    if (hold.chats.size || page.away || client.closed || pages.get(page.targetId) !== page) return
    hold.timer = setTimeout(() => {
      hold.timer = undefined
      // One too busy to say what it shows is still attached: tried again after a while.
      if (!kept(page, hold)) hold.going ??= letGo(page, hold).catch(() => rest(page)).finally(() => (hold.going = undefined))
    }, ms)
    hold.timer.unref?.()
  }

  const letGo = async (page: Page, hold: Hold) => {
    const [trees, clock] = await Promise.all([frameTrees(page), tabs.get(page.targetId)?.network ? clockOf(client, page) : 0])
    // A call came, or something to keep it for: its end looks again.
    if (hold.chats.size || kept(page, hold)) return
    hold.was = { documents: documentsIn(trees), clock }
    await quiet.away(page.sessionId)
    // From here it's away, even if that fails: taking up one that's still attached does no harm.
    page.away = true
    page.prepared = undefined
    page.children.clear()
    page.inflight.clear()
    await client.send(LET_GO, {}, page.sessionId)
  }

  const takeUp = async (page: Page, hold: Hold) => {
    await client.send(TAKE_UP, {}, page.sessionId)
    page.away = false
    try {
      // Its frames' sessions are there once it's prepared.
      const prepared = pages.prepare(page)
      const own = treeOf(page.sessionId)
      own.catch(() => {})
      await prepared
      const trees = await frameTrees(page, own)
      const tab = tabOf({ tabs }, page)
      const same = sameDocuments(page, tab, hold.was?.documents, trees)
      for (const [method, params] of hold.left.enabled) await client.send(method, params, page.sessionId, 5000).catch(() => {})
      if (tab.console || tab.network) await recordAgain(client, page, tab, same ? (hold.was?.clock ?? 0) : 0)
    } catch (error) {
      // Not set up: let go of again, and the next call takes it up from the start, once that's done.
      page.away = true
      page.prepared = undefined
      await client.send(LET_GO, {}, page.sessionId).catch(() => {})
      // A page of a tab in front that a dialog paused meanwhile: only the user can answer one Kothar didn't see open.
      if (/timed out|in time/.test(String(error))) throw new Error("Your tab isn't answering: a dialog may be open on it in the user's Chrome. Ask them to answer it, or open the page in a new tab")
      throw error
    }
    hold.was = undefined
  }

  // Whether the tab still shows the document it did. What was kept of each frame's document goes on, through the session
  // the frame has now, or goes with it.
  const sameDocuments = (page: Page, tab: Tab, before: Documents | undefined, trees: Tree[]) => {
    const now = documentsIn(trees)
    const { url, urlFragment = '' } = trees[0]!.frameTree?.frame ?? {}
    const address = url === undefined ? page.url : url + urlFragment
    const main = before && [...before.values()][0]
    if (!before || !main || main.loader !== [...now.values()][0]?.loader) {
      pages.newDocument(page, address)
      if (before) newDocument(client, page, tab)
      return false
    }
    page.url = address
    for (const [frameId, { session, loader }] of before) {
      const at = now.get(frameId)
      const stays = at?.loader === loader ? at : undefined
      if (stays?.session === session) continue
      const key = docKey(session, frameId)
      const doc = tab.docs?.get(key)
      tab.docs?.delete(key)
      if (stays && doc) tab.docs!.set(docKey(stays.session, frameId), doc)
      if (session !== page.sessionId) tab.refs.move(session, stays?.session)
    }
    return true
  }

  // Something that kept a tab may be over: looked at again after a while, unless that's planned or a call's end will.
  const again = (_params: unknown, sessionId: string | undefined) => {
    const page = sessionId === undefined ? undefined : pages.bySession(sessionId)
    const hold = page && holds.get(page.targetId)
    if (hold && !hold.timer && !hold.going) rest(page)
  }
  const offs = [
    ...['Page.javascriptDialogClosed', 'Page.frameNavigated', 'Network.loadingFinished', 'Network.loadingFailed'].map((event) => client.on(event, again)),
    client.on('Target.attachedToTarget', ({ targetInfo }, sessionId) => {
      const page = sessionId === undefined ? pages.get(targetInfo.targetId) : undefined
      if (page) rest(page)
    }),
    client.on('Target.detachedFromTarget', ({ sessionId: gone }, sessionId) => {
      if (sessionId !== undefined) return
      for (const [targetId, hold] of holds) {
        if (hold.sessionId !== gone) continue
        clearTimeout(hold.timer)
        holds.delete(targetId)
      }
    }),
  ]
  client.onClose(() => {
    for (const off of offs) off()
    for (const hold of holds.values()) clearTimeout(hold.timer)
    holds.clear()
  })
  for (const page of pages.list()) rest(page)

  // The tab, attached and set up: at once, unless it was let go of.
  const ready = async (page: Page) => {
    const hold = holdOf(page)
    if (hold.going) await hold.going
    if (page.away) {
      hold.coming ??= takeUp(page, hold).finally(() => {
        hold.coming = undefined
        rest(page)
      })
      await hold.coming
    }
    await pages.prepare(page)
  }

  return {
    ready,
    // A chat's call is on the tab, until its done.
    use(chatId: string, page: Page): Promise<void> {
      const hold = holdOf(page)
      hold.chats.add(chatId)
      clearTimeout(hold.timer)
      hold.timer = undefined
      return ready(page)
    },
    // The chat has no call going any more.
    done(chatId: string) {
      for (const [targetId, hold] of holds) {
        const page = hold.chats.delete(chatId) && pages.get(targetId)
        if (page) rest(page)
      }
    },
    // A raw call of the chat's worked on the tab: what it left there. forTurn: the agent may go on with what it was told.
    sent(chatId: string, page: Page, method: string, params: Record<string, unknown>, answer: string, forTurn: boolean, frame: boolean) {
      const hold = holdOf(page)
      if (hold.left.sent(method, params, answer, frame) || forTurn) hold.turns.add(chatId)
    },
    // What the chat has been given of the tab (a request's id, for its body) goes once it's let go of: kept for its turn.
    keepForTurn: (chatId: string, page: Page) => void holdOf(page).turns.add(chatId),
    turnEnded(chatId: string) {
      for (const [targetId, hold] of holds) {
        const page = hold.turns.delete(chatId) && pages.get(targetId)
        if (page) rest(page)
      }
    },
  }
}
export type LetGo = ReturnType<typeof createLetGo>
