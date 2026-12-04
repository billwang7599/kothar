// A chat's MCP servers tab, drawn from what the extension knows about each server: one row per server, its name on one
// line with a short status under it and an on/off switch at its end. Only the switch toggles. Pure, so the tests draw it from plain values.
import type { ExtensionListItem, ExtensionView } from '@kothar/extension-api'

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

export type TabState = { settings: string }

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

const rowOf = (server: TabServer, settings: string): ExtensionListItem => ({
  key: server.id,
  label: server.name,
  dot: !server.on ? 'faint' : server.problem?.startsWith('Needs') ? 'warning' : server.problem ? 'error' : 'success',
  excerpt: { text: subtitleOf(server) },
  ...(server.on && server.problem
    ? { link: { text: 'Fix in Settings', url: settings } }
    : { button: { label: server.name, action: { name: server.on ? 'off' : 'on', value: server.id }, pressed: server.on, switch: true } }),
})

export function renderTab(servers: TabServer[], state: TabState): ExtensionView {
  const add: ExtensionView = { type: 'link', text: 'Add servers in Settings', url: state.settings }
  if (!servers.length) return { type: 'stack', children: [{ type: 'empty', text: 'No MCP servers yet' }, add] }
  return { type: 'stack', children: [{ type: 'list', label: 'MCP servers', items: servers.map((server) => rowOf(server, state.settings)) }, add] }
}
