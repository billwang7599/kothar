// The Marketplace's Tools tab: the catalog's servers (bundled, the Catalog address's, and the Marketplace catalog's
// tool entries), and the user's own servers, each added and managed with the same cards as the Settings page.
import type { ExtensionContext, ExtensionMarketItem, ExtensionMarketListing, ExtensionMarketSection, ExtensionTag, ExtensionView } from '@kothar/extension-api'
import { checkedEntry, serverKey, type CatalogEntry } from './catalog.ts'
import { appsOf } from './imports.ts'
import { pageAction } from './settings-actions.ts'
import { addViews, importList, newImports, pasteBox, serverCard, type PageDeps, type PageState } from './settings-view.ts'
import type { ServerConfig } from './store.ts'

// A server the user added by hand, or from an entry the catalog no longer lists, is its own row.
const OWN = 'server:'
// The tab's add pane (ExtensionMarketSection.add): the paste box for a server of the user's own. An action above the
// list, not a row: it isn't a server.
export const ADD_OWN = 'add-own'
// The import list's own pane, kept for links to it. The Tools tab no longer lists it as a row: while other apps have
// servers that are new and the offer isn't dismissed, a line above the list says how many (offer), and its Import opens
// Add your own server with the import list open, so the first thing ⌘⇧X shows is never the import.
export const IMPORT = 'import'
// The server's docs, beside its header: the same words for every server, as View on GitHub is for extensions.
export const DOCS_LINK = 'Docs ↗'
export const ADD_OWN_LABEL = 'Add your own server'
export const ADD_OWN_HINT = 'Paste an address, a config snippet from a README, or a command such as npx -y some-mcp-server.'

/** The import offer above the list: how many servers, from which apps, in a sentence. */
export function importOffer(fresh: Parameters<typeof appsOf>[0]) {
  const apps = appsOf(fresh).split(', ')
  const from = apps.length > 1 ? `${apps.slice(0, -1).join(', ')} and ${apps.at(-1)}` : apps[0]
  return `${fresh.length} ${fresh.length === 1 ? 'server' : 'servers'} to import from ${from}`
}

/** What a server can use once added, as short tags, for the Marketplace's install confirmation. */
export function serverUses(entry: Pick<CatalogEntry, 'transport' | 'url' | 'command' | 'folders'>): ExtensionTag[] {
  const tools = { label: 'Agent tools', hint: 'Gives agents its tools in your chats' }
  if (entry.transport !== 'stdio') {
    let host = entry.url ?? ''
    try {
      host = new URL(host).host
    } catch {}
    return [tools, { label: host || 'Network', hint: 'Reached over the network' }]
  }
  return [
    tools,
    { label: `Runs ${entry.command?.split(/[\\/]/).pop()}`, hint: 'On this computer, with your permissions' },
    ...(entry.folders ? [{ label: 'Folders you pick', hint: 'Only the folders you choose when adding it' }] : []),
  ]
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

/**
 * The catalog with the Marketplace's own server entries added; a bundled or Catalog address entry keeps its id. One that
 * runs the same server as a ready-made entry (serverKey) isn't added twice: the ready-made one stays, marked sharedBy.
 */
export function withListed(catalog: CatalogEntry[], listed: ExtensionMarketListing[]) {
  const ids = new Set(catalog.map((entry) => entry.id))
  const keys = new Map(catalog.map((entry) => [serverKey(entry), entry.id]))
  const sharedBy = new Map<string, string>()
  const extra = listed.flatMap((listing) => {
    const entry = ids.has(listing.id) ? undefined : entryOfListing(listing)
    if (!entry) return []
    const twin = keys.get(serverKey(entry))
    if (twin) {
      if (!sharedBy.has(twin)) sharedBy.set(twin, entry.publisher)
      return []
    }
    keys.set(serverKey(entry), entry.id)
    return [entry]
  })
  return [...catalog.map((entry) => (sharedBy.has(entry.id) ? { ...entry, sharedBy: sharedBy.get(entry.id) } : entry)), ...extra]
}

// What a ready-made row says when a Marketplace server duplicates it: it's in Kothar already.
export const INCLUDED = 'Included'

export function marketItems(catalog: CatalogEntry[], servers: ServerConfig[]): ExtensionMarketItem[] {
  const listed = catalog.map((entry): ExtensionMarketItem => ({
    id: entry.id,
    name: entry.name,
    description: entry.description,
    author: entry.publisher,
    // Official is what most rows are, so it goes unsaid; a row says only what's unusual about it.
    ...(servers.some((server) => server.catalogId === entry.id)
      ? { installed: true }
      : {
          ...(entry.sharedBy
            ? { badge: { text: INCLUDED, tone: 'muted' as const } }
            : !entry.official && { badge: { text: 'Community', tone: 'muted' as const } }),
          install: { action: 'add', uses: serverUses(entry) },
        }),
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

/** Servers in other apps that are new to Kothar, while the user hasn't said Don't ask again. */
const offered = (page: PageDeps) => (page.imports && !page.imports.dismissed() ? newImports(page) : [])

/** The Tools tab, over the page's own deps (store, clients, sign-ins), with a state of its own. */
export function marketSection(deps: (listed: ExtensionMarketListing[], context: ExtensionContext) => PageDeps | undefined): ExtensionMarketSection {
  const state: PageState = {}
  let listed: ExtensionMarketListing[] = []
  const ready = (context: ExtensionContext) => {
    const found = deps(listed, context)
    if (!found) throw new Error('MCP servers is still starting')
    return found
  }
  return {
    kind: 'tool',
    add: { label: ADD_OWN_LABEL, item: ADD_OWN, hint: ADD_OWN_HINT },
    items(given, context) {
      listed = given
      return marketItems(ready(context).catalog(), ready(context).store.servers())
    },
    offer(context) {
      const fresh = offered(ready(context))
      return fresh.length ? { text: importOffer(fresh), action: 'Import' } : undefined
    },
    render(item, context) {
      const page = ready(context)
      // What the last Add or Import made shows under it, so its Sign in or Install is right there.
      const added = () => (state.justAdded ?? []).flatMap((id) => page.store.servers().filter((server) => server.id === id)).map((server) => serverCard(server, { ...state, open: server.id }, page, true))
      if (item === IMPORT) {
        // This pane is the list itself, open without anyone pressing Review; the shared state stays as it was.
        return { type: 'stack', children: [...importList({ ...state, importing: state.importing ?? { picked: {} } }, page, false), ...added()] }
      }
      if (item === ADD_OWN) {
        const importing = state.importing ?? (offered(page).length ? { picked: {} } : undefined)
        const imports: ExtensionView[] = !page.imports
          ? []
          : importing
            ? [{ type: 'card', title: 'Import from other apps', open: true, children: importList({ ...state, importing }, page) }]
            : [{ type: 'button', label: 'Import from other apps…', variant: 'ghost', action: { name: 'importOpen' } }]
        return { type: 'stack', children: [...pasteBox(state, page), ...imports, ...added()] }
      }
      const servers = serversOf(item, page.store.servers())
      const entry = page.catalog().find((e) => e.id === item)
      const views: ExtensionView[] = servers.map((server) => serverCard(server, { ...state, open: server.id }, page, true))
      if (!servers.length && entry) {
        if (state.adding?.entry !== entry.id) state.adding = { entry: entry.id, auth: entry.auth.kinds[0]! }
        views.push(...addViews(entry, state.adding.auth, state))
      }
      if (entry?.sharedBy) views.unshift({ type: 'text', small: true, tone: 'muted', text: `Comes with Kothar. ${entry.sharedBy} shared the same server in the Marketplace.` })
      // The docs go first, right under the header, where an extension's View on GitHub sits (the header is the
      // Marketplace's to draw).
      if (entry?.docs) views.unshift({ type: 'link', text: DOCS_LINK, url: entry.docs })
      if (!views.length) views.push({ type: 'empty', text: 'This server is gone.' })
      return { type: 'stack', children: views }
    },
    async onAction(action, item, context) {
      const page = ready(context)
      if (action.name === 'pastePreview' || action.name === 'importOpen') state.justAdded = undefined
      if ((item === IMPORT || item === ADD_OWN) && (action.name === 'importToggle' || action.name === 'importRun')) state.importing ??= { picked: {} }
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
        await page.clients.remove(server.id)
        page.store.remove(server.id)
      }
    },
  }
}
