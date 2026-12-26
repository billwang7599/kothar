// Does what safety.ts says before a browser tool acts: goes on, asks the user, or refuses. The tools ask only through
// here.
import type { ExtensionHost } from '@kothar/extension-api'
import { nextReady, type Page, unlessDialog } from './client.ts'
import { pathIn } from './local-files.ts'
import { type Ask, checkCall, checkLoose, checkShown, type Verdict, type Where } from './safety.ts'
import type { Connection } from './tab-connections.ts'

// For what's never asked about: said at once, so nothing (another chat taking the tab, say) comes between.
export const unlessRefused = (verdict: Verdict) => {
  if (verdict.verdict === 'refuse') throw new Error(verdict.why)
}

// What one tool call asks the user.
export type Asks = {
  // Does what safety.ts says of something the call is about to do: nothing, asks the user, or refuses. Not asked again
  // when the call's one card said it (begin).
  permit(verdict: Verdict): Promise<void>
  // The user's own "Ask before each browser action": one card for the call, saying too what it's known to ask about by
  // itself (carried; of a batch, among so many steps).
  begin(action: Verdict, carried: Verdict[], steps?: number): Promise<void>
}

export function createAsks(host: ExtensionHost, chatId: string): Asks {
  // What the call's card said beyond the call itself, each good for one time. Only the very same thing counts: a page
  // that went elsewhere while the card was up is another upload.
  const agreed: string[] = []
  const saidBy = ({ card }: Ask) => JSON.stringify(card)
  const ask = async (verdict: Verdict) => {
    unlessRefused(verdict)
    if (verdict.verdict !== 'ask') return
    const answer = await host.requestPermission(chatId, verdict.card, { changes: !verdict.reads })
    if (!answer.allow) throw new Error(answer.message ?? `The user said no${verdict.no ? ` to ${verdict.no}` : ''}`)
  }
  return {
    async permit(verdict) {
      const at = verdict.verdict === 'ask' ? agreed.indexOf(saidBy(verdict)) : -1
      if (at === -1) return ask(verdict)
      agreed.splice(at, 1)
    },
    async begin(action, carried, steps) {
      carried.forEach(unlessRefused)
      const asked = carried.filter((verdict) => verdict.verdict === 'ask')
      await ask(checkCall(action, asked, steps))
      agreed.push(...asked.map(saidBy))
    },
  }
}

// Local pages open without asking only where Kothar can keep them from loading other files.
export const where = (connection: Connection, page: Page, session?: string): Where => ({ page: page.url, files: connection.quiet.guards(session) ? connection.files : undefined })

// Before a tab goes to an address: asked if need be, and a yes to a file lasts as long as the connection.
export const mayOpen = async (asks: Asks, connection: Connection, url: string, verdict: Verdict) => {
  await asks.permit(verdict)
  if (verdict.verdict === 'ask') connection.files.give(url)
}

// The user said yes to a local file a tab opens. Where Kothar can't hold it, that's a yes to the tab too, not asked again.
export const knownLoose = (connection: Connection, page: Page, url: string) => {
  if (pathIn(url) !== undefined && !connection.quiet.guards(page.sessionId)) connection.loose.add(page.sessionId)
}

// Before a tab's page is read or acted on: it may show a local file nobody was asked about, in the page or in a frame
// of it. Nothing to do for a page of the web, which can't show one.
export const mayShow = async (asks: Asks, connection: Connection, page: Page, readyCapMs: number) => {
  const { client, pages, quiet, files, loose } = connection
  if (!pages.isLocal(page) || loose.has(page.sessionId)) return
  if (quiet.held(page.sessionId)) return mayOpen(asks, connection, page.url, checkShown(page.url, files))
  // A page that was there before Kothar held it: loaded again, now held to its files.
  if (quiet.guards(page.sessionId) && !page.dialog) {
    const { url } = await pages.describe(page)
    if (/^https?:/i.test(url)) return
    if (/^file:/i.test(url)) {
      await mayOpen(asks, connection, url, checkShown(url, files))
      await unlessDialog(client, page, async () => {
        const ready = nextReady(client, page, 10_000, readyCapMs)
        await client.send('Page.reload', {}, page.sessionId)
        await ready
      })
      if (quiet.held(page.sessionId)) return quiet.note(page.sessionId, 'Kothar loaded this page again, to keep it from showing local files outside the folders.')
    }
  }
  await asks.permit(checkLoose(page.url))
  loose.add(page.sessionId)
}
