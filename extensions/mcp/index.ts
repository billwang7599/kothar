// MCP servers: connects the user's MCP servers (GitHub, Linear, a local filesystem server, …) to their chats, on every
// engine, with Kothar as the only MCP client. Each server's tools are relayed through Kothar's own MCP server, named
// <server>__<tool>, so engines see only Kothar's server: pi works as the others do, secrets stay in Kothar, and
// every call is checked (Kothar's permission card, or the server's "allow" setting) and recorded in the Activity.
//
// Which servers a chat gets: those switched on, on for its space (all spaces or chosen ones), and not switched off for
// the chat. A change counts from the chat's next message, since each message's session lists its tools once.
import type { ChatDetail, ChatSummary, Extension, ExtensionContext, ExtensionHost, ExtensionTool, ExtensionView, McpToolResult, ToolFrameSource } from '@kothar/extension-api'
import { forModel, openApps, type Apps } from './apps.ts'
import { mergedCatalog, parseCatalog, type CatalogEntry } from './catalog.ts'
import { join } from 'node:path'
import { openClients, type Clients } from './clients.ts'
import { detectAuth } from './detect.ts'
import { findImports, openImportChoice, type Found } from './imports.ts'
import { openInBrowser, openOAuth, type OAuth } from './oauth.ts'
import { marketSection, withListed } from './market.ts'
import { relayedName } from './names.ts'
import { openRuntimes } from './runtime.ts'
import { pageAction, renderPage, type PageState } from './settings-view.ts'
import { openStore, type CachedTool, type ServerConfig, type Store } from './store.ts'

export const EXTENSION_ID = 'mcp'
// Each chat's servers switched off for it alone, in its own folder (so it goes with the chat).
export const CHAT_OFF_FILE = 'servers-off.json'
// What a permission request for a relayed tool is called, as the card shows it: MCP <server id>/<tool>.
const REQUEST = /^MCP ([a-z0-9][a-z0-9_-]*)\/(.+)$/
const SETTINGS_LINK = `kothar:settings/extension:${EXTENSION_ID}`

// What went wrong with a server, in words, for the row under its name.
const problemOf = (status: { state: string; error?: string }) => {
  const why = status.error?.replace(/\s+/g, ' ').trim()
  return `${status.state === 'needs-sign-in' ? 'Needs sign-in' : 'Failed'}${why ? `: ${why}` : ''}`
}

export type McpOptions = {
  shell?: string
  sleep?: (ms: number) => Promise<void>
  fetch?: typeof fetch
  // Opens a sign-in page in the user's browser; tests follow it themselves.
  openUrl?: (url: string) => void | Promise<void>
  signInTimeoutMs?: number
}

export type McpExtension = Extension & {
  state(): { store?: Store; clients?: Clients; oauth?: OAuth }
  // Switches servers off for one chat alone (the chat's MCP tab), from its next message.
  setChatOff(chatId: string, serverIds: string[]): void
}

export function createMcpExtension(options: McpOptions = {}): McpExtension {
  let host: ExtensionHost | undefined
  let store: Store | undefined
  let clients: Clients | undefined
  let oauth: OAuth | undefined
  let apps: Apps | undefined
  let values: ExtensionContext['values'] = {}
  // What the Settings page shows between renders, and the remote catalog's entries once read.
  const page: PageState = { query: '' }
  let remote: CatalogEntry[] = []
  let remoteFrom = ''
  // Servers being listed for the first time, so each starts once.
  const warming = new Set<string>()
  const shell = options.shell ?? process.env.SHELL ?? '/bin/zsh'
  // Whether each local server's runtime (Node.js, uv, Docker) is on this Mac, checked through the Machine.
  const runtimes = openRuntimes({
    run: () => host?.run,
    // Tests run servers without a login shell (shell ''); the check still needs one to look with.
    shell: shell || '/bin/sh',
    dir: () => (store ? join(store.dir, 'installers') : undefined),
    now: () => host?.now().getTime() ?? Date.now(),
    changed: () => host?.refresh(),
    ...(options.fetch && { fetch: options.fetch }),
  })
  // Servers in Claude Desktop, Claude Code and Cursor, read when a page draws (a few seconds apart at most), never at
  // session start; and the user's "Don't ask again".
  let scanned: { at: number; found: Found[] } | undefined
  const importChoice = openImportChoice(() => store?.dir)
  const imports = {
    find() {
      const now = Date.now()
      if (!host) return []
      if (!scanned || now - scanned.at > 5000) {
        const folders = host.chats().filter((chat) => !chat.parentId && !chat.archived).flatMap((chat) => chat.folders ?? [])
        scanned = { at: now, found: findImports(host.home, folders) }
      }
      return scanned.found
    },
    dismissed: () => importChoice.dismissed(),
    dismiss: () => importChoice.dismiss(),
  }
  // What an own remote server wants before it answers, asked with the headers the user gave it.
  const detect = (server: ServerConfig) =>
    detectAuth(server.url!, server.transport === 'sse' ? 'sse' : 'http', options.fetch ?? fetch, { ...server.headers, ...store?.secrets(server.id).headers })

  const open = (context: ExtensionContext) => {
    host = context.host
    values = context.values
    void loadRemote(context.values)
    if (store) return
    store = openStore(context.host.storage.dir)
    const signIns = openOAuth({
      store,
      now: () => context.host.now().getTime(),
      record: (event) => clients?.record(event),
      openUrl: options.openUrl ?? openInBrowser,
      ...(options.signInTimeoutMs && { timeoutMs: options.signInTimeoutMs }),
    })
    oauth = signIns
    clients = openClients({
      authProvider: (server) => (server.auth === 'oauth' ? signIns.provider(server) : undefined),
      beforeConnect: (server) => (server.auth === 'oauth' ? signIns.refreshIfDue(server) : Promise.resolve()),
      beforeLocalStart: (server) => runtimes.ensure(server),
      store,
      home: context.host.home,
      now: () => context.host.now().getTime(),
      record: (event) => host?.activity(event),
      idleMs: () => Math.max(1, Number(values.idleMinutes ?? 10)) * 60_000,
      shell,
      ...(options.sleep && { sleep: options.sleep }),
      toolsChanged: () => host?.refresh(),
      statusChanged: () => host?.refresh(),
    })
    apps = openApps({
      store,
      clients,
      onFor: (server, caller) => serversFor(caller).some((s) => s.id === server.id),
      appsOn: () => values.apps !== false,
      now: () => context.host.now().getTime(),
    })
  }

  // The remote catalog (the Catalog address setting), read once per address; a bad one adds nothing.
  const loadRemote = async (settings: ExtensionContext['values']) => {
    const address = String(settings.catalogUrl ?? '').trim()
    if (address === remoteFrom) return
    remoteFrom = address
    remote = []
    if (!/^https:\/\//.test(address)) return
    try {
      const response = await (options.fetch ?? fetch)(address, { signal: AbortSignal.timeout(15_000) })
      if (response.ok) remote = parseCatalog(await response.text())
    } catch {
      // The bundled catalog still shows.
    }
    host?.refresh()
  }
  const catalog = () => mergedCatalog(remote)
  const pageDeps = () => ({ store: store!, clients: clients!, catalog, host: host!, oauth: oauth!, runtimes, detect, imports })

  const spaceIdOf = (chatId: string) => {
    try {
      return host?.space(chatId)?.id
    } catch {
      return undefined
    }
  }
  const offFor = (chatId: string): string[] => {
    try {
      const saved: unknown = JSON.parse(host?.chatStorage(chatId).read(CHAT_OFF_FILE) ?? '[]')
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  }
  // A worker follows its lead's per-chat switches as well as its own.
  const chatOff = (chat: ChatSummary) => [...offFor(chat.id), ...(chat.parentId ? offFor(chat.parentId) : [])]
  const onInSpace = (server: ServerConfig, spaceId: string | undefined) =>
    server.spaces === 'all' || (spaceId !== undefined && server.spaces.includes(spaceId))
  const serversFor = (chat: ChatSummary) => {
    if (!store) return []
    const off = chatOff(chat)
    const spaceId = spaceIdOf(chat.id)
    return store.servers().filter((server) => server.enabled && onInSpace(server, spaceId) && !off.includes(server.id))
  }

  const setOff = (chatId: string, serverIds: string[]) =>
    host?.chatStorage(chatId).write(CHAT_OFF_FILE, `${JSON.stringify([...new Set(serverIds)])}\n`)
  // The servers on for the chat's space, whether or not the chat switched them off.
  const serversInSpace = (chat: ChatSummary) => {
    const spaceId = spaceIdOf(chat.id)
    return store?.servers().filter((server) => server.enabled && onInSpace(server, spaceId)) ?? []
  }
  // The chat's MCP tab: each server on for its space, with a switch for this chat alone.
  const chatTab = (chat: ChatDetail): ExtensionView => {
    const off = chatOff(chat)
    return {
      type: 'stack',
      children: [
        {
          type: 'list',
          items: serversInSpace(chat).map((server) => {
            const isOff = off.includes(server.id)
            const status = clients!.status(server.id)
            const broken = !isOff && (status.state === 'failed' || status.state === 'needs-sign-in')
            return {
              key: server.id,
              label: server.name,
              dot: isOff ? ('faint' as const) : status.state === 'failed' ? ('error' as const) : status.state === 'needs-sign-in' ? ('warning' as const) : ('success' as const),
              detail: isOff ? 'Off for this chat' : `${clients!.tools(server.id).length} tools`,
              ...(broken && { description: problemOf(status) }),
              ...(broken
                ? { link: { text: 'Fix in Settings', url: SETTINGS_LINK } }
                : { button: isOff ? { label: 'Turn on here', action: { name: 'on', value: server.id } } : { label: 'Turn off here', action: { name: 'off', value: server.id } } }),
            }
          }),
        },
        {
          type: 'text',
          small: true,
          tone: 'muted',
          text: 'Counts from your next message; a tool switched off is refused at once.',
        },
        { type: 'link', text: 'Add servers and keys in Settings', url: SETTINGS_LINK },
      ],
    }
  }

  const deny = (text: string): McpToolResult => ({ content: [{ type: 'text', text }], isError: true })

  const withFrame = (frame: ToolFrameSource | undefined) => (frame ? { frame } : {})
  const relayed = (server: ServerConfig, tool: CachedTool): ExtensionTool => ({
    name: relayedName(server.id, tool.name),
    description: `[${server.name}] ${tool.description ?? tool.annotations?.title ?? tool.name}`,
    inputSchema: tool.inputSchema,
    offered: () => true,
    result: 'mcp',
    group: server.name,
    ...withFrame(apps?.frameFor(server, tool)),
    async run(input, { caller }) {
      // Read again, so a server switched off or changed mid-turn isn't called with old settings.
      const current = store?.server(server.id)
      if (!current?.enabled || !serversFor(caller).some((s) => s.id === server.id)) {
        return deny(`${server.name} is switched off for this chat`)
      }
      const reads = tool.annotations?.readOnlyHint === true
      const answer = await host!.requestPermission(
        caller.id,
        { name: `MCP ${server.id}/${tool.name}`, summary: `${server.name}: ${tool.annotations?.title ?? tool.name}`, kind: 'mcp', input },
        { changes: !reads },
      )
      if (!answer.allow) return deny(answer.message ?? `The user didn't allow ${tool.name} on ${server.name}`)
      return clients!.call(current, tool.name, input, caller.id)
    },
  })

  return {
    id: EXTENSION_ID,
    name: 'MCP servers',
    description: 'Connect MCP servers (GitHub, Linear, a filesystem, …) to your chats, on every engine, through Kothar.',
    enabledByDefault: true,
    settings: [
      {
        key: 'idleMinutes',
        label: 'Stop an idle server after (minutes)',
        description: 'A server Kothar started stops when nothing has called it for this long, and starts again when needed.',
        type: 'number',
        default: 10,
        min: 1,
        max: 240,
        integer: true,
      },
      {
        key: 'apps',
        label: 'Show MCP Apps in chats',
        description:
          'A tool that comes with a page (a chart, form or map) shows it under its call, sandboxed. Each server can switch its own off.',
        type: 'boolean',
        default: true,
      },
      {
        key: 'catalogUrl',
        label: 'Catalog address',
        description: 'An https address of a catalog in the same JSON format as the built-in one, added to it. Leave blank for the built-in catalog only.',
        type: 'text',
        default: '',
        rows: 1,
      },
    ],
    settingsView: {
      render(context) {
        open(context)
        return renderPage(page, pageDeps())
      },
      async onAction(action, context) {
        open(context)
        await pageAction(action, page, pageDeps())
        context.host.refresh()
      },
    },
    marketplace: marketSection((listed, context) => {
      open(context)
      return { ...pageDeps(), catalog: () => withListed(catalog(), listed) }
    }),
    panels: [
      {
        id: 'servers',
        title: 'MCP servers',
        icon: 'plug',
        shown: (chat) => !!store && serversInSpace(chat).length > 0,
        render: (chat) => chatTab(chat),
        onAction(action, chat, context) {
          open(context)
          const id = String(action.value ?? '')
          const off = offFor(chat.id)
          if (action.name === 'off') setOff(chat.id, [...off, id])
          if (action.name === 'on') setOff(chat.id, off.filter((other) => other !== id))
          context.host.refresh(chat.id)
        },
      },
    ],
    state: () => ({ store, clients, oauth }),
    setChatOff: (chatId, serverIds) => setOff(chatId, serverIds),

    onStart(context) {
      open(context)
    },
    onSettingsChanged(_changed, context) {
      values = context.values
      void loadRemote(context.values)
    },
    async onStop() {
      await clients?.stopAll()
    },
    onChatCreated(_chat, context) {
      open(context)
    },

    // Tools from the servers on for this chat, as each last listed them. A server never listed yet starts now, in
    // the background, so its tools are there from the chat's next message; not while Kothar is only listing them.
    toolsFor(caller, context, options) {
      open(context)
      return serversFor(caller).flatMap((server) => {
        const tools = clients!.tools(server.id)
        if (!options?.listing && !tools.length && !warming.has(server.id) && !clients!.running(server.id) && clients!.status(server.id).state === 'stopped') {
          warming.add(server.id)
          void clients!
            .test(server)
            .catch(() => {})
            .finally(() => warming.delete(server.id))
        }
        return tools.filter(forModel).map((tool) => relayed(server, tool))
      })
    },

    // The servers on for this chat that haven't listed their tools yet: Settings counts them as "not counted yet".
    toolsPending(caller, context) {
      open(context)
      return serversFor(caller)
        .filter((server) => !clients!.tools(server.id).length && !clients!.running(server.id))
        .map((server) => server.name)
    },

    // A server's "allow" setting answers its own tools' requests: all of them, or the ones it marks read-only.
    onPermissionRequested(request) {
      const match = REQUEST.exec(request.name)
      const server = match && store?.server(match[1]!)
      if (!server || server.approval === 'ask') return undefined
      if (server.approval === 'all') return { allow: true }
      const tool = clients!.tools(server.id).find((t) => t.name === match![2])
      return tool?.annotations?.readOnlyHint === true ? { allow: true } : undefined
    },
  }
}

export default createMcpExtension()
