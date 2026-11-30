// MCP Apps (SEP-1865, spec 2026-01-26): a tool that names a ui:// page shows it under its call in the chat. Kothar is
// the only client of the user's servers, so it reads the page itself and answers the page's tool calls and resource
// reads through the same connection, as the server's tools (visibility "app") and the server's "allow" setting say.
import type { ChatSummary, ToolFrame, ToolFrameReply, ToolFrameSource } from '@kothar/extension-api'
import { MCP_APP_MIME, type Clients } from './clients.ts'
import type { CachedTool, ServerConfig, Store } from './store.ts'

// How long a page read from a server is used again before it's read afresh.
export const PAGE_CACHE_MS = 5 * 60_000

export type AppsDeps = {
  store: Store
  clients: Clients
  // Whether the server is on for the chat now.
  onFor: (server: ServerConfig, caller: ChatSummary) => boolean
  // The Show MCP Apps setting.
  appsOn: () => boolean
  now: () => number
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Whether the agent may call the tool: not one the server keeps for its pages alone (visibility ["app"]). */
export const forModel = (tool: CachedTool) => !tool.ui?.visibility || tool.ui.visibility.includes('model')
/** Whether a page may call the tool: its visibility includes "app", which it does by default. */
export const forApp = (tool: CachedTool) => !tool.ui?.visibility || tool.ui.visibility.includes('app')
/** Whether the server shows its apps: Show MCP Apps is on, and the server's own switch isn't off. */
export const showsApps = (server: ServerConfig, appsOn: boolean) => appsOn && server.apps !== false

const titleOf = (tool: CachedTool) => tool.annotations?.title ?? tool.name

/** The HTML and its _meta.ui from a resources/read answer, or an error saying why it isn't an MCP App page. */
export function pageOf(read: { contents?: unknown }, uri: string): { html: string; meta: Record<string, unknown> } {
  const contents = Array.isArray(read.contents) ? read.contents.filter(isRecord) : []
  const content = contents.find((c) => c.uri === uri) ?? contents[0]
  if (!content) throw new Error(`${uri} has no content`)
  const mime = String(content.mimeType ?? '')
  if (mime.split(';')[0]!.trim() !== 'text/html') throw new Error(`${uri} isn't an MCP App page (${mime || 'no type'}, not ${MCP_APP_MIME})`)
  const html = typeof content.text === 'string' ? content.text : typeof content.blob === 'string' ? Buffer.from(content.blob, 'base64').toString('utf8') : ''
  if (!html.trim()) throw new Error(`${uri} is empty`)
  const meta = isRecord(content._meta) && isRecord(content._meta.ui) ? content._meta.ui : {}
  return { html, meta }
}

export function openApps(deps: AppsDeps) {
  const cache = new Map<string, { at: number; page: { html: string; meta: Record<string, unknown> } }>()

  const readPage = async (server: ServerConfig, uri: string, chatId: string) => {
    const key = `${server.id}\n${uri}`
    const kept = cache.get(key)
    if (kept && deps.now() - kept.at < PAGE_CACHE_MS) return kept.page
    const page = pageOf(await deps.clients.read(server, uri, chatId), uri)
    cache.set(key, { at: deps.now(), page })
    return page
  }

  // The server's "allow" setting: every call, or the ones its tools mark read-only.
  const allowedBySetting = (server: ServerConfig, tool: CachedTool) =>
    server.approval === 'all' || (server.approval === 'reads' && tool.annotations?.readOnlyHint === true)

  return {
    /** The page source for a tool that names a ui:// page, while its server shows apps. */
    frameFor(server: ServerConfig, tool: CachedTool): ToolFrameSource | undefined {
      const uri = tool.ui?.resourceUri
      if (!uri || !showsApps(server, deps.appsOn())) return undefined
      return {
        async render(_input, _result, { caller }): Promise<ToolFrame | undefined> {
          const current = deps.store.server(server.id)
          if (!current || !showsApps(current, deps.appsOn())) return undefined
          const { html, meta } = await readPage(current, uri, caller.id)
          const csp = isRecord(meta.csp) ? meta.csp : undefined
          return {
            html,
            label: `${current.name}: ${titleOf(tool)}`,
            tool: { name: tool.name, ...(tool.description !== undefined && { description: tool.description }), inputSchema: tool.inputSchema },
            ...(csp && { csp: csp as ToolFrame['csp'] }),
            ...(typeof meta.prefersBorder === 'boolean' && { border: meta.prefersBorder }),
          }
        },
        async request(method, params, { caller, approved }): Promise<ToolFrameReply> {
          const current = deps.store.server(server.id)
          if (!current?.enabled || !deps.onFor(current, caller)) throw new Error(`${server.name} is switched off for this chat`)
          if (!showsApps(current, deps.appsOn())) throw new Error(`${server.name}'s apps are switched off`)
          if (method === 'resources/read') {
            const asked = String(params.uri ?? '')
            if (!asked) throw new Error('No uri')
            return { result: await deps.clients.read(current, asked, caller.id) }
          }
          const name = String(params.name ?? '')
          const target = deps.clients.tools(current.id).find((t) => t.name === name)
          if (!target || !forApp(target)) throw new Error(`${server.name} has no tool "${name}" its pages may call`)
          if (!approved && !allowedBySetting(current, target)) return { ask: `Run ${titleOf(target)} on ${current.name}` }
          const args = isRecord(params.arguments) ? params.arguments : {}
          return { result: await deps.clients.call(current, name, args, caller.id) }
        },
      }
    },
    forget: () => cache.clear(),
  }
}

export type Apps = ReturnType<typeof openApps>
