// The Marketplace's Tools tab: the catalog's servers (bundled, the Catalog address's, and the Marketplace catalog's
// tool entries), and the user's own servers, each added and managed with the same cards as the Settings page.
import type { ExtensionContext, ExtensionMarketItem, ExtensionMarketListing, ExtensionMarketSection, ExtensionView } from '@kothar/extension-api'
import { checkedEntry, type CatalogEntry } from './catalog.ts'
import { appsOf } from './imports.ts'
import { addCard, importList, newImports, pageAction, pasteBox, serverCard, type PageDeps, type PageState } from './settings-view.ts'
import type { ServerConfig } from './store.ts'

// A server the user added by hand, or from an entry the catalog no longer lists, is its own row.
const OWN = 'server:'
// The first row: the paste box for a server of the user's own.
export const ADD_OWN = 'add-own'
// The offer to import servers from other apps, above it while there's something new and it isn't dismissed.
export const IMPORT = 'import'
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
      const page = ready(context)
      const fresh = page.imports && !page.imports.dismissed() ? newImports(page) : []
      const offer: ExtensionMarketItem[] = fresh.length
        ? [{ id: IMPORT, name: `Import ${fresh.length} server${fresh.length === 1 ? '' : 's'} from ${appsOf(fresh)}?`, description: 'A one-time copy of servers you set up in other apps. Pick which ones.', author: 'You' }]
        : []
      return [...offer, ADD_OWN_ITEM, ...marketItems(page.catalog(), page.store.servers())]
    },
    render(item, context) {
      const page = ready(context)
      // What the last Add or Import made shows under it, so its Sign in or Install is right there.
      const added = () => (state.justAdded ?? []).flatMap((id) => page.store.servers().filter((server) => server.id === id)).map((server) => serverCard(server, { ...state, open: server.id }, page))
      if (item === IMPORT) {
        // This pane is the list itself, open without anyone pressing Review; the shared state stays as it was.
        return { type: 'stack', children: [...importList({ ...state, importing: state.importing ?? { picked: {} } }, page, false), ...added()] }
      }
      if (item === ADD_OWN) {
        const imports: ExtensionView[] = !page.imports
          ? []
          : state.importing
            ? [{ type: 'card', title: 'Import from other apps', open: true, children: importList(state, page) }]
            : [{ type: 'button', label: 'Import from other apps…', variant: 'ghost', action: { name: 'importOpen' } }]
        return { type: 'stack', children: [...pasteBox(state, page), ...imports, ...added()] }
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
      if (action.name === 'pastePreview' || action.name === 'importOpen') state.justAdded = undefined
      if (item === IMPORT && (action.name === 'importToggle' || action.name === 'importRun')) state.importing ??= { picked: {} }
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
