// MCP servers: connects the user's MCP servers (GitHub, Linear, a local filesystem server, …) to their chats, on every
// engine, with Kothar as the only MCP client. Each server's tools are relayed through Kothar's own MCP server, named
// <server>__<tool>, so engines see only Kothar's server: pi works as the others do, secrets stay in Kothar, and
// every call is checked (Kothar's permission card, or the server's "allow" setting) and recorded in the Activity.
//
// Which servers a chat gets is decided in server-scope.ts. Settings shows it as one switch a server, On in every space;
// each space switches them in its MCP tab (or in the server's options in Settings), or asks its agent to (the
// mcp_servers tool). A change counts from the chat's next message, since each message's session lists its tools once.
import type { ChatDetail, ChatSummary, Extension, ExtensionContext, ExtensionHost, ExtensionTool, ExtensionView, McpToolResult, ToolFrameSource } from '@kothar/extension-api'
import { forModel, openApps, type Apps } from './apps.ts'
import { mergedCatalog, parseCatalog, type CatalogEntry } from './catalog.ts'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openClients, type Clients } from './clients.ts'
import { detectAuth } from './detect.ts'
import { cursorProjectServers, cursorSetup, findImports, importSetupServers, openImportChoice, type Found } from './imports.ts'
import { openInBrowser, openOAuth, type OAuth } from './oauth.ts'
import { marketSection, withListed } from './market.ts'
import { counted, relayedName } from './names.ts'
import { openRuntimes } from './runtime.ts'
import { openServerScope } from './server-scope.ts'
import { pageAction } from './settings-actions.ts'
import { renderPage, type PageState } from './settings-view.ts'
import { openStore, type CachedTool, type ServerConfig, type Store } from './store.ts'
import { filtered, renderTab, type TabServer } from './panel.ts'

export const EXTENSION_ID = 'mcp'
// What a permission request for a relayed tool is called, as the card shows it: MCP <server id>/<tool>.
const REQUEST = /^MCP ([a-z0-9][a-z0-9_-]*)\/(.+)$/
// Stop an idle server after: its slider's stops, finer at the low end where the choice matters.
export const IDLE_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 240] as const
const SETTINGS_LINK = `kothar:settings/extension:${EXTENSION_ID}`
// Add servers…: the Marketplace's MCP servers list, where Settings' button of the same name goes too.
const ADD_LINK = 'kothar:marketplace/tool'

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
  const page: PageState = {}
  let remote: CatalogEntry[] = []
  let remoteFrom = ''
  // Servers being listed for the first time, so each starts once.
  const warming = new Set<string>()
  const shell = options.shell ?? process.env.SHELL ?? '/bin/zsh'
  // Which servers each chat gets.
  const scope = openServerScope({ store: () => store, host: () => host })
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
      onFor: (server, caller) => scope.serversFor(caller).some((s) => s.id === server.id),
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
  const pageDeps = () => ({ store: store!, clients: clients!, catalog, host: host!, home: homedir(), oauth: oauth!, runtimes, detect, imports, spaceOff: scope.offFor, onForSpace: scope.onForSpace, setForSpace: scope.setForSpace })

  // What each chat's tab remembers between draws, for as long as Kothar runs: the servers switched since its last
  // message (each with whether it was on before, so switching back clears it), the rows unfolded, and what's searched.
  const switched = new Map<string, Map<string, boolean>>()
  const unfolded = new Map<string, Set<string>>()
  const searched = new Map<string, string>()
  // The chat's MCP tab: one row per server, with its switch.
  const chatTab = (chat: ChatDetail): ExtensionView => {
    const lead = !chat.parentId
    const spaceId = scope.spaceOf(chat)
    const off = scope.offIn(chat)
    const pending = switched.get(chat.id)
    const servers: TabServer[] = scope.switchable(chat).map((server) => {
      const on = lead ? scope.onForSpace(server, spaceId) : !off.includes(server.id)
      const status = clients!.status(server.id)
      const tools = clients!.tools(server.id)
      const broken = status.state === 'failed' || status.state === 'needs-sign-in'
      return {
        id: server.id,
        name: server.name,
        on,
        reach: !lead ? 'inherited' : server.spaces === 'all' ? 'every' : 'space',
        ...(broken && { problem: problemOf(status) }),
        ...((tools.length || clients!.running(server.id)) && { tools: tools.map((tool) => tool.name) }),
        ...(pending?.has(server.id) && { pending: true }),
      }
    })
    // Servers added but every one off in Settings: the tab stays, and says where to turn one on. Its switches would
    // only pick spaces for a server that's off everywhere, so it offers none.
    if (lead && !servers.length && store!.servers().length) return offInSettings()
    return renderTab(servers, { open: unfolded.get(chat.id) ?? new Set(), query: searched.get(chat.id) ?? '', settings: SETTINGS_LINK, add: ADD_LINK })
  }
  const offInSettings = (): ExtensionView => {
    const all = store!.servers()
    const text = all.length === 1 ? `${all[0]!.name} is off` : `Your ${all.length} MCP servers are off`
    return { type: 'stack', children: [{ type: 'empty', text }, { type: 'link', text: 'Turn on in Settings', url: SETTINGS_LINK }] }
  }
  // Switches a server from a chat's tab, and remembers it as changed until the chat's next message.
  const switchFrom = (chat: ChatSummary, id: string, on: boolean) => {
    const before = scope.switchFrom(chat, id, on)
    if (before === undefined) return
    const pending = switched.get(chat.id) ?? new Map<string, boolean>()
    if (!pending.has(id)) pending.set(id, before)
    if (pending.get(id) === on) pending.delete(id)
    if (pending.size) switched.set(chat.id, pending)
    else switched.delete(chat.id)
  }
  const toggle = <T>(map: Map<string, Set<T>>, key: string, item: T, open?: boolean) => {
    const set = new Set(map.get(key))
    if (open ?? !set.has(item)) set.add(item)
    else set.delete(item)
    map.set(key, set)
  }

  // A damaged servers or keys file is usually found while Kothar starts, with no window to say so in: the user hears of
  // it once, in the chat of their next message (a subagent's isn't one they read), and in Settings until dismissed.
  let filesChecked = false
  const tellDamaged = (chat: ChatSummary, to: ExtensionHost) => {
    if (chat.parentId || chat.worker) return
    if (!filesChecked) store!.unreadable()
    filesChecked = true
    for (const text of store!.damaged.tell()) to.note(chat.id, text)
  }

  // The agent's own switch: list the servers and whether each is on in its space, or turn one on or off there.
  const serversTool: ExtensionTool = {
    name: 'mcp_servers',
    description:
      "The user's MCP servers in this space. action 'list': each server, whether it's on in this space, and its tool count. " +
      "action 'set' with server (an id from list) and on (true or false): turns it on or off for this whole space, from the " +
      'next message. Turning one on asks the user first. Only the space\'s own chat can change them, not a subagent.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'set'] },
        server: { type: 'string', description: "A server's id, as list shows it" },
        on: { type: 'boolean', description: 'true to turn it on in this space, false to turn it off' },
      },
      required: ['action'],
    },
    offered: () => true,
    async run(input, { caller, host: callHost }) {
      if (!store || !clients) throw new Error('MCP servers are still starting; try again in a moment')
      const spaceId = scope.spaceOf(caller)
      if (input.action === 'list') {
        const servers = store.servers()
        if (!servers.length) return 'No MCP servers yet. The user adds them in Settings → MCP servers.'
        const lines = servers.map((server) => {
          const count = clients!.tools(server.id).length
          const state = !server.enabled
            ? 'off in Settings (only the user can turn it on there)'
            : `${scope.onForSpace(server, spaceId) ? 'on' : 'off'} in this space (${server.spaces === 'all' ? 'on in every space by default' : 'off unless a space turns it on'})`
          return `- ${server.id} (${server.name}): ${state}, ${counted(count, 'tool')}`
        })
        return `${lines.join('\n')}\nChanges count from the next message.`
      }
      if (input.action !== 'set') throw new Error("action must be 'list' or 'set'")
      if (caller.parentId) throw new Error("A subagent can't change its space's MCP servers. Ask the chat that started you, or the user, to change them in the space's MCP servers tab.")
      if (spaceId === undefined) throw new Error('This chat is in no space')
      const server = store.server(String(input.server ?? ''))
      if (!server) throw new Error(`No MCP server with the id ${JSON.stringify(input.server ?? '')}; call list for the ids`)
      if (typeof input.on !== 'boolean') throw new Error('on must be true or false')
      if (!server.enabled) throw new Error(`${server.name} is off in Settings, so it's off in every space. Only the user can turn it on there.`)
      const now = scope.onForSpace(server, spaceId)
      if (now === input.on) return `${server.name} is already ${now ? 'on' : 'off'} in this space.`
      if (input.on) {
        const answer = await callHost.requestPermission(
          caller.id,
          { name: `Turn on MCP server ${server.id}`, summary: `Turn on ${server.name} in this space (adds its tools from the next message)`, kind: 'other', input: { server: server.id } },
          { changes: true },
        )
        if (!answer.allow) throw new Error(answer.message ?? `The user didn't allow turning on ${server.name}`)
      }
      scope.setForSpace(spaceId, server.id, input.on)
      callHost.refresh(caller.id)
      return `${server.name} is ${input.on ? 'on' : 'off'} in this space from the next message.`
    },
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
    async run(input, { caller, signal }) {
      // Stopped already: no card for a call that won't be made.
      signal?.throwIfAborted()
      // Read again, so a server switched off or changed mid-turn isn't called with old settings.
      const current = store?.server(server.id)
      if (!current?.enabled || !scope.serversFor(caller).some((s) => s.id === server.id)) {
        return deny(`${server.name} is switched off for this chat`)
      }
      const reads = tool.annotations?.readOnlyHint === true
      const answer = await host!.requestPermission(
        caller.id,
        { name: `MCP ${server.id}/${tool.name}`, summary: `${server.name}: ${tool.annotations?.title ?? tool.name}`, kind: 'mcp', input },
        { changes: !reads },
      )
      if (!answer.allow) return deny(answer.message ?? `The user didn't allow ${tool.name} on ${server.name}`)
      return clients!.call(current, tool.name, input, caller.id, signal)
    },
  })

  return {
    id: EXTENSION_ID,
    name: 'MCP servers',
    summary: 'Connect outside tools like GitHub or Linear',
    docs: 'https://kothar.sh/docs/extensions/#your-own-mcp-servers',
    description: 'Connect services such as GitHub, Linear or Notion, so agents can use them.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch.
    alwaysOn: true,
    settings: [
      {
        key: 'idleMinutes',
        label: 'Stop idle servers after (minutes)',
        description: 'It starts again by itself when an agent needs it.',
        hint: 'A server stops when nothing has called it for this long.',
        type: 'number',
        default: 10,
        min: 1,
        max: 240,
        integer: true,
        slider: { steps: IDLE_STEPS },
        // Hardly anyone changes it or the next one.
        advanced: true,
      },
      {
        key: 'apps',
        label: 'Show MCP Apps in chats',
        description: 'A chart, form or map a tool sends shows under its call.',
        hint: 'Sandboxed. Each server can switch its own off in its options.',
        type: 'boolean',
        default: true,
        advanced: true,
      },
      {
        key: 'catalogUrl',
        label: 'Catalog address',
        description: 'An https address of a catalog in Kothar’s format, added to Kothar’s own.',
        hint: 'The same JSON format as Kothar’s catalog. Leave blank for Kothar’s catalog only.',
        type: 'text',
        default: '',
        rows: 1,
        // Few people point Kothar at a catalog of their own.
        advanced: true,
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
        // Shown when the chat has servers to switch; in a space's lead chat also when every one is off in Settings, to
        // say where to turn one on. With none added its icon stays away; opened from ⌘P, it says where to add them.
        shown: (chat) => !!store && (scope.switchable(chat).length > 0 || !chat.parentId),
        empty: () => !store?.servers().length,
        render: (chat) => chatTab(chat),
        onAction(action, chat, context) {
          open(context)
          const value = String(action.value ?? '')
          if (action.name === 'on' || action.name === 'off') switchFrom(chat, value, action.name === 'on')
          else if (action.name === 'open') toggle(unfolded, chat.id, value)
          else if (action.name === 'search') searched.set(chat.id, value)
          // Enter in the search box unfolds the first server that matches.
          else if (action.name === 'top') {
            searched.set(chat.id, value)
            const first = filtered(scope.switchable(chat), value)[0]
            if (first) toggle(unfolded, chat.id, first.server.id, true)
          } else return
          context.host.refresh(chat.id)
        },
      },
    ],
    tools: [serversTool],
    state: () => ({ store, clients, oauth }),
    setChatOff: (chatId, serverIds) => scope.setOff(chatId, serverIds),

    onStart(context) {
      open(context)
    },
    // Import from your setup: Cursor's servers (no engine reads Cursor's files).
    findSetup(context) {
      return cursorSetup(context.host.home)
    },
    importSetup(picked, context) {
      // The picked projects' own Cursor servers too, read now that the user imports them; a server already picked is
      // left to that one.
      const servers = [...picked.mcpServers, ...cursorProjectServers(picked.projectFolders ?? [])]
      if (!servers.length) return { done: [] }
      open(context)
      const result = importSetupServers(store!, servers, context.host.now())
      context.host.refresh()
      return result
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
    // A message sent: the servers switched in its chat now count, so their rows say what they give again.
    onTurnStarted({ chat }, context) {
      open(context)
      tellDamaged(chat, context.host)
      if (switched.delete(chat.id)) context.host.refresh(chat.id)
    },
    onChatRemoved(chat) {
      switched.delete(chat.id)
      unfolded.delete(chat.id)
      searched.delete(chat.id)
    },
    onSpaceRemoved(space, context) {
      open(context)
      scope.forgetSpace(space.id)
    },

    // Tools from the servers on for this chat, as each last listed them. A server never listed yet starts now, in
    // the background, so its tools are there from the chat's next message; not while Kothar is only listing them.
    toolsFor(caller, context, options) {
      open(context)
      return scope.serversFor(caller).flatMap((server) => {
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
      return scope.serversFor(caller)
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
