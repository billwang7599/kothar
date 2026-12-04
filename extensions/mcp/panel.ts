// A chat's MCP servers tab, drawn from what the extension knows about each server: one row per server, its name on one
// line with a short status under it and an on/off switch at its end. Only the switch toggles; clicking the row unfolds
// its tools in place. Pure, so the tests draw it from plain values.
import type { ExtensionListItem, ExtensionView } from '@kothar/extension-api'

// How tall an unfolded server's tool list grows before it scrolls inside (px): about eight names.
const TOOLS_HEIGHT = 176

export type TabServer = {
  id: string
  name: string
  on: boolean
  // Where it's on: in every space by default, only in this space, or (in a subagent's own chat) in its space.
  reach: 'every' | 'space' | 'inherited'
  // What went wrong, in words, when it's on but can't run: "Needs sign-in", "Failed: …".
  problem?: string
  // Its tools as it last listed them, by name; undefined while it hasn't listed them yet.
  tools?: string[]
  // Switched since this chat's last message, so the change counts from the next one.
  pending?: boolean
}

export type TabState = { open: ReadonlySet<string>; settings: string }

const count = (n: number) => `${n} ${n === 1 ? 'tool' : 'tools'}`
const REACH = { every: 'every space', space: 'this space only', inherited: 'on in this space' } as const

// The quieter line under a server's name: what it gives this chat, or why it can't.
export function subtitleOf(server: TabServer): string {
  if (server.pending) return 'From your next message'
  if (!server.on) return 'Off'
  if (server.problem) return server.problem
  const tools = server.tools === undefined ? 'Starts when first used' : count(server.tools.length)
  return `${tools} · ${REACH[server.reach]}`
}

const rowOf = (server: TabServer, open: boolean, settings: string): ExtensionListItem => ({
  key: server.id,
  label: server.name,
  dot: !server.on ? 'faint' : server.problem?.startsWith('Needs') ? 'warning' : server.problem ? 'error' : 'success',
  excerpt: { text: subtitleOf(server) },
  action: { name: 'open', value: server.id },
  ...(open && { selected: true }),
  ...(server.on && server.problem
    ? { link: { text: 'Fix in Settings', url: settings } }
    : { button: { label: server.name, action: { name: server.on ? 'off' : 'on', value: server.id }, pressed: server.on, switch: true } }),
})

// What an unfolded server shows under its row: its tools, one per line, in a short list that scrolls, and the way to
// its settings.
const toolsOf = (server: TabServer, settings: string): ExtensionView => ({
  type: 'stack',
  gap: 'tight',
  children: [
    server.tools?.length
      ? {
          type: 'stack',
          maxHeight: TOOLS_HEIGHT,
          gap: 'tight',
          children: server.tools.map((name): ExtensionView => ({ type: 'text', text: name, mono: true, tone: 'muted' })),
        }
      : { type: 'text', small: true, tone: 'faint', text: server.tools ? 'No tools' : 'Its tools show once it has started' },
    { type: 'link', text: 'Open in Settings', url: settings },
  ],
})

export function renderTab(servers: TabServer[], state: TabState): ExtensionView {
  const add: ExtensionView = { type: 'link', text: 'Add servers in Settings', url: state.settings }
  if (!servers.length) return { type: 'stack', children: [{ type: 'empty', text: 'No MCP servers yet' }, add] }
  const children: ExtensionView[] = []
  // One list, broken after each unfolded server for its tools, so the rows keep their order and nothing jumps.
  let rows: ExtensionListItem[] = []
  const flush = () => {
    if (rows.length) children.push({ type: 'list', label: 'MCP servers', items: rows })
    rows = []
  }
  for (const server of servers) {
    const open = state.open.has(server.id)
    rows.push(rowOf(server, open, state.settings))
    if (open) {
      flush()
      children.push(toolsOf(server, state.settings))
    }
  }
  flush()
  children.push(add)
  return { type: 'stack', children }
}
