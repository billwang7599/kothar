// The Marketplace's Tools tab: the catalog's servers (bundled, the Catalog address's, and the Marketplace catalog's
// tool entries), and the user's own servers, each added and managed with the same cards as the Settings page.
import type { ExtensionContext, ExtensionMarketItem, ExtensionMarketListing, ExtensionMarketSection, ExtensionView } from '@kothar/extension-api'
import { checkedEntry, type CatalogEntry } from './catalog.ts'
import { addCard, pageAction, pasteBox, serverCard, type PageDeps, type PageState } from './settings-view.ts'
import type { ServerConfig } from './store.ts'

// A server the user added by hand, or from an entry the catalog no longer lists, is its own row.
const OWN = 'server:'
// The first row: the paste box for a server of the user's own.
export const ADD_OWN = 'add-own'
const ADD_OWN_ITEM: ExtensionMarketItem = {
  id: ADD_OWN,
  name: 'Add your own server',
  description: 'Paste an address, a config snippet from a README, or a command such as npx -y some-mcp-server.',
  author: 'You',
}

/** A Marketplace catalog tool entry as an MCP catalog entry: its server, named and described by the listing. */
export function entryOfListing(listing: ExtensionMarketListing): CatalogEntry | undefined {
  return checkedEntry({
    official: false,
    ...listing.server,
    id: listing.id,
    name: listing.name,
    description: listing.description,
    publisher: listing.author,
  })
}

/** The catalog with the Marketplace's own tool entries added; a bundled or Catalog address entry keeps its id. */
export function withListed(catalog: CatalogEntry[], listed: ExtensionMarketListing[]) {
  const ids = new Set(catalog.map((entry) => entry.id))
  const extra = listed.flatMap((listing) => {
    const entry = ids.has(listing.id) ? undefined : entryOfListing(listing)
    return entry ? [entry] : []
  })
  return [...catalog, ...extra]
}

export function marketItems(catalog: CatalogEntry[], servers: ServerConfig[]): ExtensionMarketItem[] {
  const listed = catalog.map((entry): ExtensionMarketItem => ({
    id: entry.id,
    name: entry.name,
    description: entry.description,
    author: entry.publisher,
    ...(servers.some((server) => server.catalogId === entry.id)
      ? { installed: true }
      : { badge: entry.official ? { text: 'Official', tone: 'muted' as const } : { text: 'Community', tone: 'warning' as const } }),
  }))
  const ids = new Set(catalog.map((entry) => entry.id))
  const own = servers
    .filter((server) => !server.catalogId || !ids.has(server.catalogId))
    .map((server): ExtensionMarketItem => ({
      id: `${OWN}${server.id}`,
      name: server.name,
      author: server.publisher ?? 'You',
      installed: true,
    }))
  return [...listed, ...own]
}

/** The servers a row stands for: those added from its catalog entry, or its one own server. */
export const serversOf = (item: string, servers: ServerConfig[]) =>
  item.startsWith(OWN) ? servers.filter((server) => server.id === item.slice(OWN.length)) : servers.filter((server) => server.catalogId === item)

/** The Tools tab, over the page's own deps (store, clients, sign-ins), with a state of its own. */
export function marketSection(deps: (listed: ExtensionMarketListing[], context: ExtensionContext) => PageDeps | undefined): ExtensionMarketSection {
  const state: PageState = { query: '' }
  let listed: ExtensionMarketListing[] = []
  const ready = (context: ExtensionContext) => {
    const found = deps(listed, context)
    if (!found) throw new Error('MCP servers is still starting')
    return found
  }
  return {
    kind: 'tool',
    items(given, context) {
      listed = given
      const { store, catalog } = ready(context)
      return [ADD_OWN_ITEM, ...marketItems(catalog(), store.servers())]
    },
    render(item, context) {
      const page = ready(context)
      if (item === ADD_OWN) {
        // What the last Add made shows under the box, so its Sign in or Install is right there.
        const added = (state.justAdded ?? []).flatMap((id) => page.store.servers().filter((server) => server.id === id))
        return { type: 'stack', children: [...pasteBox(state, page), ...added.map((server) => serverCard(server, { ...state, open: server.id }, page))] }
      }
      const servers = serversOf(item, page.store.servers())
      const entry = page.catalog().find((e) => e.id === item)
      const views: ExtensionView[] = servers.map((server) => serverCard(server, { ...state, open: server.id }, page))
      if (!servers.length && entry) {
        if (state.adding?.entry !== entry.id) state.adding = { entry: entry.id, auth: entry.auth.kinds[0]! }
        views.push(addCard(entry, state.adding.auth, state))
      }
      if (entry?.docs) views.push({ type: 'link', text: `${entry.name}'s docs`, url: entry.docs })
      if (!views.length) views.push({ type: 'empty', text: 'This server is gone.' })
      return { type: 'stack', children: views }
    },
    async onAction(action, item, context) {
      const page = ready(context)
      if (action.name === 'pastePreview') state.justAdded = undefined
      if (action.name === 'pick' || action.name === 'add') {
        const entry = page.catalog().find((e) => e.id === item)
        if (entry && state.adding?.entry !== entry.id) state.adding = { entry: entry.id, auth: entry.auth.kinds[0]! }
      }
      await pageAction(action, state, page)
      page.host.refresh()
    },
    async uninstall(item, context) {
      const page = ready(context)
      for (const server of serversOf(item, page.store.servers())) {
        await page.clients.reset(server.id)
        page.store.remove(server.id)
      }
    },
  }
}
