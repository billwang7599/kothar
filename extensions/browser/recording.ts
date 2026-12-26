// Starts what browser_console and browser_network show (logs.ts) on a tab, the first time an agent asks for it there, and
// starts it again once Kothar is back at a tab it had let go of (let-go.ts).
import type { CdpClient, Page } from './client.ts'
import { ConsoleLog, EARLIER_REQUESTS, NetworkLog, requestsSince } from './logs.ts'
import { dialogText } from './page-reader.ts'
import { WATCH_EVENTS } from './relay.ts'
import { type Connection, type Tab, tabOf } from './tab-connections.ts'

// The events they need passed on, beyond those every tab passes on (agent.js WATCHABLE).
const CONSOLE_EVENTS = ['Runtime.consoleAPICalled', 'Runtime.exceptionThrown', 'Log.entryAdded']
const NETWORK_EVENTS = ['Network.responseReceived', 'Network.webSocketCreated', 'Network.webSocketClosed']

// Asks the tab to pass these events on too (the relay; a plain Chrome sends them anyway once their domain is on).
const watch = (client: CdpClient, page: Page, methods: string[]) => client.send(WATCH_EVENTS, { methods }, page.sessionId).catch(() => {})

// Runtime.enable and Log.enable hand over what the page logged before.
const listen = async (client: CdpClient, page: Page) => {
  await watch(client, page, CONSOLE_EVENTS)
  await Promise.all([client.send('Runtime.enable', {}, page.sessionId), client.send('Log.enable', {}, page.sessionId)])
}

const valueOf = (client: CdpClient, page: Page, expression: string) =>
  client.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression, returnByValue: true }, page.sessionId, 5000).then(
    ({ result }) => result.value,
    () => undefined,
  )

/** The tab's console, kept from the first ask on. */
export const consoleOf = async ({ client, tabs }: Connection, page: Page) => {
  const tab = tabOf({ tabs }, page)
  if (tab.console) return tab.console
  if (page.dialog) throw new Error(dialogText(page))
  const log = new ConsoleLog()
  tab.console = log
  try {
    await listen(client, page)
  } catch (error) {
    tab.console = undefined
    throw error
  }
  return log
}

/** The tab's requests, recorded from the first ask on, after those the page's own timing list already holds. */
export const networkOf = async ({ client, tabs }: Connection, page: Page) => {
  const tab = tabOf({ tabs }, page)
  if (tab.network) return tab.network
  if (page.dialog) throw new Error(dialogText(page))
  const log = new NetworkLog()
  await watch(client, page, NETWORK_EVENTS)
  log.earlier(await valueOf(client, page, EARLIER_REQUESTS))
  tab.network = log
  return log
}

/** The page's own clock as Kothar lets go of the tab, for what its requests did after. */
export const clockOf = async (client: CdpClient, page: Page) => {
  const now = await valueOf(client, page, 'performance.now()')
  return typeof now === 'number' ? now : 0
}

/** Goes on with what the tab had, with what it missed. clock: as it was when Kothar let go; 0 for a new document. */
export const recordAgain = async (client: CdpClient, page: Page, { console, network }: Tab, clock: number) => {
  const again = async () => {
    console?.catchUp()
    try {
      if (console) await listen(client, page)
    } finally {
      console?.caughtUp()
    }
  }
  const missed = async () => {
    if (!network) return
    await watch(client, page, NETWORK_EVENTS)
    network.missed(await valueOf(client, page, requestsSince(clock)))
  }
  await Promise.all([again(), missed()])
}
