// Settings → MCP servers: the user's servers (status, on/off, what each runs, who may call its tools
// without asking, which spaces, its secrets, Test connection). Adding them (the catalog, a paste box, importing from
// other apps) is the Tools tab's (market.ts), drawn with the cards and boxes here.
// What a page is showing (a picked entry, an open server, a paste) lives here between renders.
import type { ExtensionAction, ExtensionHost, ExtensionListItem, ExtensionTone, ExtensionView } from '@kothar/extension-api'
import { serverFromEntry, type CatalogEntry } from './catalog.ts'
import type { Clients, State } from './clients.ts'
import type { Detected } from './detect.ts'
import type { Found } from './imports.ts'
import type { OAuth } from './oauth.ts'
import { counted } from './names.ts'
import { maskedParts, secretName } from './masking.ts'
import { kindOf, linesOf, pairs, parsePaste, serverFromDraft, type Draft } from './paste.ts'
import { runtimeOf, type Runtimes } from './runtime.ts'
import { fileText, keyLabel, keyWords, shareFile, type Shared } from './share.ts'
import { everySpace, hint, pickedSpaces, type Approval, type AuthKind, type CachedTool, type ServerConfig, type Store } from './store.ts'
import { messageOf } from './util.ts'

// Past this many tools across the servers that are on, the page warns: each is sent to the model every message.
export const MANY_TOOLS = 60

export type PageState = {
  open?: string
  adding?: { entry: string; auth: AuthKind }
  // The paste box: what was pasted and the servers read from it, waiting for Add. key starts the box over after Add.
  paste?: { text: string; drafts: Draft[] }
  pasteKey?: number
  // The servers the last Add made, for a pane that shows them where they were added (the Marketplace's).
  justAdded?: string[]
  // The import list while it's open: the servers the user ticked or unticked (the rest follow their default).
  importing?: { picked: Record<string, boolean> }
  // at: what the message is about (a server's id, 'add', 'paste' or 'pasteDetails'), so it shows beside that action.
  message?: { tone: ExtensionTone; text: string; at: string }
  busy?: string
  // When each sign-in under way was started (server id → epoch ms), for the waiting notice's live time.
  signing?: Record<string, number>
  // A local server's first turn-on, waiting for the user to say it may run on their Mac: in every space, or in one.
  trust?: { id: string; space?: string }
  // Share, on a server the user added: its form, then the file it made (shared), with what was typed kept for Edit.
  sharing?: { id: string; description?: string; author?: string; shared?: Shared; errors?: { description?: string; author?: string } }
  // What Share was last given, so Share… again (on this server or another) starts from it.
  shareDraft?: { id: string; description: string; author: string }
}

export type PageDeps = {
  store: Store
  clients: Clients
  catalog: () => CatalogEntry[]
  host: ExtensionHost
  // The user's home folder, so Share leaves paths on this Mac out of the file.
  home?: string
  // Sign-ins to remote servers (oauth.ts).
  oauth?: Pick<OAuth, 'signIn' | 'signOut' | 'signingIn' | 'signedIn'>
  // Whether a local server's command (npx, uvx, docker) is on this Mac, and installing it (runtime.ts).
  runtimes?: Pick<Runtimes, 'status' | 'check' | 'recheck' | 'install'>
  // What a remote server the user added wants before it answers (detect.ts).
  detect?: (server: ServerConfig) => Promise<Detected>
  // Servers set up in Claude Desktop, Claude Code and Cursor, and whether the user said "Don't ask again" (imports.ts).
  imports?: { find: () => Found[]; dismissed: () => boolean; dismiss: () => void }
  // The servers a space switched off for itself (its lead chat's off file), so turning a server from on in every space
  // to off by default can keep it in the spaces using it.
  spaceOff?: (spaceId: string) => string[]
  // Whether a server is on in a space, and turning it on or off there (the same as the space's MCP tab does).
  onForSpace?: (server: ServerConfig, spaceId: string) => boolean
  setForSpace?: (spaceId: string, serverId: string, on: boolean) => void
}

const TONES: Record<State, ExtensionTone> = { connected: 'success', starting: 'accent', stopped: 'faint', failed: 'error', 'needs-sign-in': 'warning' }
const WORDS: Record<State, string> = { connected: 'Running', starting: 'Starting', stopped: 'Stopped', failed: 'Failed', 'needs-sign-in': 'Needs sign-in' }
const APPROVALS: { value: Approval; label: string; hint: string }[] = [
  { value: 'ask', label: 'Every call', hint: 'Each call asks in the chat' },
  { value: 'reads', label: 'All but read-only', hint: 'Read-only tools don’t ask' },
  { value: 'all', label: 'Never', hint: 'Only for a server you fully trust' },
]
const OFF_NOTE = 'It stays off until you turn it on.'
export const SERVERS_LINE = 'Agents on every engine get their tools. Your keys never reach an engine.'
const SERVERS_MORE = 'Kothar connects to these servers itself and offers their tools as its own. Changes count from a chat’s next message; a tool switched off is refused at once.'

const act = (name: string, value?: ExtensionAction['value']): ExtensionAction => (value === undefined ? { name } : { name, value })
const spacesOf = (host: ExtensionHost) => host.chats().filter((chat) => !chat.parentId && chat.keepsContext && !chat.archived)
const messageAt = (state: PageState, at: string): ExtensionView[] =>
  state.message?.at === at ? [{ type: 'text', text: state.message.text, tone: state.message.tone, small: true }] : []
const errorAt = (state: PageState, at: string) => (state.message?.at === at && state.message.tone === 'error' ? state.message.text : undefined)

export function renderPage(state: PageState, deps: PageDeps): ExtensionView {
  const { store, clients } = deps
  const servers = store.servers()
  const children: ExtensionView[] = []
  const on = servers.filter((server) => server.enabled && (server.spaces === 'all' || server.spaces.length > 0))
  const tools = on.reduce((sum, server) => sum + clients.tools(server.id).length, 0)
  if (tools > MANY_TOOLS) {
    children.push({
      type: 'text',
      tone: 'warning',
      text: `${counted(tools, 'tool')} from ${counted(on.length, 'server')} are offered to every chat that has them, and each tool's description is sent with every message. To save tokens, switch a server off in every space and on only in the spaces that need it (in its options or the space's MCP tab).`,
    })
  }

  // The row above ("Your MCP servers", Add servers…) names this list, so it has no heading of its own; the line about how
  // servers reach agents follows it, quietly, rather than standing between the row and its list.
  children.push({
    type: 'list',
    empty: 'None yet.',
    // One row a server: its name, a line under it saying where it's on and what it has (or what it needs first), and
    // one switch, On in every space. Clicking the row opens its options, where each space can be switched apart.
    items: servers.map((server): ExtensionListItem => {
      const status = clients.status(server.id)
      const need = needOf(server, deps, state)
      const everywhere = server.enabled && server.spaces === 'all'
      return {
        key: server.id,
        label: server.name,
        dot: need ? (need.tone ?? 'warning') : status.state === 'failed' ? 'error' : !isOn(server) ? 'faint' : status.state === 'stopped' ? 'faint' : TONES[status.state],
        description: need ? need.text : summaryOf(server, deps),
        selected: state.open === server.id,
        action: act(state.open === server.id ? 'close' : 'open', server.id),
        // What it needs first (Sign in, Install) takes the switch's place until it's done.
        button: need?.button ?? { label: `${server.name} on in every space`, hint: 'On in every space', switch: true, pressed: everywhere, action: act('every', { server: server.id, on: !everywhere }) },
        ...(need?.link && { link: need.link }),
      }
    }),
  })
  const open = servers.find((server) => server.id === state.open)
  if (open) children.push(serverCard(open, state, deps))
  // One quiet line; the how (Kothar connects itself, when changes count) is behind its ⓘ.
  children.push({ type: 'text', small: true, tone: 'muted', text: SERVERS_LINE, hint: SERVERS_MORE })

  return { type: 'stack', children }
}

// A remote server's connected state reads "Connected", a failed one "Can't connect"; a local one runs or fails.
const wordOf = (server: ServerConfig, state: State) =>
  server.transport === 'stdio' ? WORDS[state] : state === 'connected' ? 'Connected' : state === 'failed' ? 'Can’t connect' : WORDS[state]

// On anywhere: on in every space, or in some.
const isOn = (server: ServerConfig) => server.enabled && (server.spaces === 'all' || server.spaces.length > 0)

// The keys a server was set up with but that have no value saved yet.
export const missingKeys = (server: ServerConfig, store: Pick<Store, 'secrets'>) => {
  const names = [...(server.secretEnv ?? []), ...(server.secretHeaders ?? [])]
  if (!names.length) return []
  const saved = store.secrets(server.id)
  return names.filter((name) => !(saved.env?.[name] ?? saved.headers?.[name])?.trim())
}

const names = (list: string[]) => (list.length <= 2 ? list.join(' and ') : `${list.length} spaces`)

// The line under a server's name: where it's on, then its tool count. A failure says so first.
function summaryOf(server: ServerConfig, deps: PageDeps) {
  const status = deps.clients.status(server.id)
  const count = deps.clients.tools(server.id).length
  const spaces = spacesOf(deps.host)
  let where: string
  if (!server.enabled) where = 'Off'
  else if (server.spaces === 'all') {
    const off = spaces.filter((space) => (deps.spaceOff?.(space.id) ?? []).includes(server.id)).map((space) => space.name)
    where = off.length ? `On in every space but ${names(off)}` : 'On in every space'
  } else {
    const listed = server.spaces
    const using = spaces.filter((space) => listed.includes(space.id)).map((space) => space.name)
    where = using.length ? `On in ${names(using)}` : 'Off'
  }
  const parts = [
    ...(status.state === 'failed' ? [wordOf(server, status.state)] : []),
    where,
    ...(count ? [counted(count, 'tool')] : []),
  ]
  return parts.join(' · ')
}

// What a server needs before it can work, for its row: its runtime (Node.js, uv, Docker), a sign-in, or its keys.
function needOf(
  server: ServerConfig,
  deps: PageDeps,
  state?: PageState,
): { text: string; tone?: ExtensionTone; button?: { label: string; action: ExtensionAction }; link?: { text: string; url: string } } | undefined {
  const runtime = deps.runtimes?.status(server)
  if (runtime && server.command && (runtime.state === 'missing' || runtime.state === 'installing')) {
    const info = runtimeOf(server.command)
    if (runtime.state === 'installing') return { text: `Installing ${info.label}…` }
    return {
      text: info.download ? `Needs ${info.label}` : `Can't find ${maskedParts([server.command])}`,
      ...(info.install ? { button: { label: 'Install', action: act('install', server.id) } } : info.download ? { link: { text: 'Download', url: info.download } } : {}),
    }
  }
  if (server.transport !== 'stdio' && server.auth === 'oauth' && deps.oauth) {
    // Under way, the row says so and offers Cancel in the Sign in button's place, so the switch never flashes back.
    if (state?.busy === `signin:${server.id}`) return { text: 'Opening your browser…', tone: 'accent' }
    if (deps.oauth.signingIn(server.id)) return { text: 'Waiting for your browser…', tone: 'accent', button: { label: 'Cancel', action: act('cancelSignin', server.id) } }
    if (!deps.oauth.signedIn(server.id)) return { text: 'Needs sign-in', button: { label: 'Sign in', action: act('signin', server.id) } }
  }
  if (server.auth !== 'oauth' && missingKeys(server, deps.store).length) return { text: 'Needs keys' }
  return undefined
}

// A server that's the same as one the user has: the same address, or the same command and arguments.
export const sameServer = (a: Pick<ServerConfig, 'url' | 'command' | 'args'>, b: Pick<ServerConfig, 'url' | 'command' | 'args'>) =>
  a.url ? a.url.replace(/\/$/, '') === b.url?.replace(/\/$/, '') : !!a.command && a.command === b.command && (a.args ?? []).join('\0') === (b.args ?? []).join('\0')

// The paste box: one field for an address, a config snippet or a command; Check reads it into a preview of what Add
// adds, with an Edit details fold when it's one server.
export function pasteBox(state: PageState, deps: Pick<PageDeps, 'store'>): ExtensionView[] {
  const views: ExtensionView[] = [
    {
      type: 'form',
      key: `paste-${state.pasteKey ?? 0}`,
      fields: [
        {
          name: 'text',
          label: 'Your own server',
          rows: 3,
          mono: true,
          value: state.paste?.text ?? '',
          placeholder: 'https://mcp.example.com/mcp\nnpx -y @modelcontextprotocol/server-memory\n{"mcpServers": {"name": {"command": "…"}}}',
          hint: 'An address, a command or a config snippet. One a line for several.',
        },
      ],
      submit: { label: 'Check', action: 'pastePreview' },
      ...(state.paste && { cancel: { label: 'Clear', action: act('pasteClear') } }),
      ...(errorAt(state, 'paste') && { error: errorAt(state, 'paste') }),
    },
  ]
  const drafts = state.paste?.drafts ?? []
  if (!drafts.length) return views
  const servers = deps.store.servers()
  views.push({
    type: 'list',
    label: drafts.length === 1 ? 'Will add' : `Will add ${drafts.length}`,
    items: drafts.map((draft, i): ExtensionListItem => {
      const secrets = Object.keys(draft.transport === 'stdio' ? draft.env : draft.headers).filter(secretName)
      const dup = servers.find((server) => sameServer(draft, server))
      return {
        key: `draft-${i}`,
        label: draft.name,
        detail: kindOf(draft),
        description: maskedParts(draft.transport === 'stdio' ? [draft.command!, ...(draft.args ?? [])] : [draft.url!]),
        badges: [
          ...(secrets.length ? [{ text: `${secrets.length} key${secrets.length === 1 ? '' : 's'} kept secret`, tone: 'muted' as const, hint: secrets.join(', ') }] : []),
          ...(dup ? [{ text: `Same as ${dup.name}`, tone: 'warning' as const }] : []),
        ],
      }
    }),
  })
  if (drafts.length === 1) {
    const draft = drafts[0]!
    const local = draft.transport === 'stdio'
    views.push({
      type: 'card',
      title: 'Edit details',
      open: false,
      children: [
        {
          type: 'form',
          key: `details-${state.pasteKey ?? 0}-${draft.name}`,
          fields: [
            { name: 'name', label: 'Name', value: draft.name },
            local
              ? { name: 'env', label: 'Environment (KEY=value a line)', rows: 3, mono: true, value: linesOf(draft.env, '='), hint: 'Keys, tokens and secrets go in a private file' }
              : { name: 'headers', label: 'Headers (Name: value a line)', rows: 3, mono: true, value: linesOf(draft.headers, ':'), hint: 'Keys, tokens and Authorization go in a private file' },
          ],
          submit: { label: 'Save details', action: 'pasteDetails' },
          ...(errorAt(state, 'pasteDetails') && { error: errorAt(state, 'pasteDetails') }),
        },
      ],
    })
  }
  views.push({
    type: 'row',
    children: [
      { type: 'button', label: drafts.length === 1 ? 'Add' : `Add ${drafts.length} servers`, variant: 'primary', action: act('pasteAdd') },
      { type: 'text', text: OFF_NOTE, small: true, tone: 'muted' },
    ],
  })
  return views
}

// The servers found in other apps that the user doesn't have yet.
export const newImports = (deps: Pick<PageDeps, 'store' | 'imports'>) => {
  const servers = deps.store.servers()
  return (deps.imports?.find() ?? []).filter((one) => !servers.some((server) => sameServer(one.draft, server)))
}

// The import list: each server found, ticked unless the user already has it, and Import, Cancel, Don't ask again.
export function importList(state: PageState, deps: Pick<PageDeps, 'store' | 'imports'>, closes = true): ExtensionView[] {
  const found = deps.imports?.find() ?? []
  if (!found.length) {
    return [
      { type: 'empty', text: 'No MCP servers found in Claude Desktop, Claude Code or Cursor.' },
      ...(closes ? [{ type: 'button' as const, label: 'Close', variant: 'ghost' as const, action: act('importClose') }] : []),
    ]
  }
  const servers = deps.store.servers()
  const picked = state.importing?.picked ?? {}
  const chosen = found.filter((one) => picked[one.key] ?? !servers.some((server) => sameServer(one.draft, server)))
  return [
    {
      type: 'list',
      label: 'Servers found',
      items: found.map((one): ExtensionListItem => {
        const dup = servers.find((server) => sameServer(one.draft, server))
        const on = chosen.includes(one)
        return {
          key: one.key,
          label: one.draft.name,
          dot: on ? 'success' : 'faint',
          detail: kindOf(one.draft),
          description: maskedParts(one.draft.transport === 'stdio' ? [one.draft.command!, ...(one.draft.args ?? [])] : [one.draft.url!]),
          badges: [
            { text: one.app, tone: 'muted' as const, hint: one.file },
            ...(dup ? [{ text: 'Already added', tone: 'warning' as const, hint: `Same as your ${dup.name}` }] : []),
          ],
          button: { label: on ? 'Leave out' : 'Include', action: act('importToggle', one.key) },
        }
      }),
    },
    {
      type: 'text',
      small: true,
      tone: 'muted',
      text: 'A one-time copy: Kothar never changes these apps’ files and doesn’t read them again. Environment values and headers are copied too; ones that look like keys go in Kothar’s secrets file, readable only by you.',
    },
    {
      type: 'row',
      children: [
        { type: 'button', label: chosen.length === 1 ? 'Import 1 server' : `Import ${chosen.length} servers`, variant: 'primary', disabled: !chosen.length, action: act('importRun') },
        ...(closes ? [{ type: 'button' as const, label: 'Cancel', variant: 'ghost' as const, action: act('importClose') }] : []),
        ...(deps.imports && !deps.imports.dismissed() ? [{ type: 'button' as const, label: 'Don’t ask again', variant: 'ghost' as const, action: act('importDismiss') }] : []),
      ],
    },
    { type: 'text', text: OFF_NOTE, small: true, tone: 'muted' },
  ]
}

// A local server's runtime, in its card: missing (Install, or Download), installing (what it's doing), or nothing.
function runtimeViews(server: ServerConfig, deps: PageDeps): ExtensionView[] {
  const runtime = deps.runtimes?.status(server)
  if (!runtime || !server.command || runtime.state === 'present' || runtime.state === 'checking') return []
  const info = runtimeOf(server.command)
  if (runtime.state === 'installing') {
    return [
      { type: 'row', children: [{ type: 'text', small: true, tone: 'accent', text: `Installing ${info.label}…` }, ...(runtime.since ? [{ type: 'elapsed' as const, since: runtime.since, small: true, tone: 'muted' as const }] : [])] },
      ...(runtime.text ? [{ type: 'text' as const, text: runtime.text, small: true, mono: true, tone: 'muted' as const }] : []),
    ]
  }
  return [
    {
      type: 'text',
      small: true,
      tone: 'warning',
      text: info.download ? `Needs ${info.label}: ${maskedParts([server.command])} isn’t on this Mac, so Kothar won’t start it.` : `Can’t find ${maskedParts([server.command])} on this Mac, so Kothar won’t start it.`,
    },
    ...(runtime.error ? [{ type: 'text' as const, text: runtime.error, small: true, tone: 'error' as const }] : []),
    {
      type: 'row',
      children: [
        ...(info.install
          ? [{ type: 'button' as const, label: `Install ${info.label}`, variant: 'primary' as const, action: act('install', server.id), hint: 'With Homebrew, else its official installer' }]
          : info.download
            ? [{ type: 'link' as const, text: `Download ${info.label}`, url: info.download }]
            : []),
        { type: 'button', label: 'Check again', action: act('recheck', server.id) },
      ],
    },
  ]
}

// A remote server's sign-in, at the top of its card: one notice that steps from Sign in to waiting for the browser to
// a quiet Signed in (or what went wrong, with Try again). Each step is a new notice, so it rises in rather than snaps.
export function signInViews(server: ServerConfig, state: PageState, oauth: NonNullable<PageDeps['oauth']>): ExtensionView[] {
  const signIn = act('signin', server.id)
  if (state.busy === `signin:${server.id}`) return [{ type: 'notice', tone: 'info', busy: true, text: 'Opening your browser…' }]
  const pending = oauth.signingIn(server.id)
  if (pending) {
    const since = state.signing?.[server.id]
    return [
      {
        type: 'notice',
        tone: 'info',
        busy: true,
        text: 'Waiting for your browser…',
        ...(since !== undefined && { since }),
        hint: 'Finish signing in there, then come back',
        buttons: [
          { type: 'link', text: 'Open again', url: pending.url },
          { type: 'button', label: 'Cancel', variant: 'ghost', action: act('cancelSignin', server.id) },
        ],
      },
    ]
  }
  const failed = state.message?.at === `signin:${server.id}` ? state.message.text : undefined
  if (failed) return [{ type: 'notice', tone: 'error', text: failed, buttons: [{ type: 'button', label: 'Try again', variant: 'primary', action: signIn }] }]
  if (oauth.signedIn(server.id)) return [{ type: 'text', small: true, tone: 'success', text: 'Signed in' }]
  return [
    {
      type: 'notice',
      tone: 'warning',
      text: 'Sign in to use it',
      buttons: [{ type: 'button', label: 'Sign in', variant: 'primary', hint: 'Opens its sign-in page in your browser', action: signIn }],
    },
  ]
}

/** Why a sign-in didn't finish, in plain words; nothing for one the user cancelled. */
export function signInError(error: unknown, name: string): string | undefined {
  const text = messageOf(error)
  if (/cancelled/i.test(text)) return undefined
  if (/took too long/i.test(text)) return 'Signing in took too long.'
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network/i.test(text)) return `Couldn’t reach ${name}.`
  if (/state mismatch/i.test(text)) return 'That sign-in didn’t come from Kothar, so it was refused.'
  if (/gave no sign-in page/i.test(text)) return `${name} didn’t offer a sign-in page.`
  if (/doesn't allow sign-in/i.test(text)) return text
  const said = /^The server said no: (.+)$/.exec(text)?.[1]
  if (said) return `${name} said no: ${said}`
  return `Couldn’t sign in to ${name}.`
}

// A server's options. withSwitch: the card stands alone (the Tools tab's pane, with no row above it), so it carries
// the On in every space switch itself.
export function serverCard(server: ServerConfig, state: PageState, deps: PageDeps, withSwitch = false): ExtensionView {
  const { clients, store } = deps
  const status = clients.status(server.id)
  const tools = clients.tools(server.id)
  const local = server.transport === 'stdio'
  const what = clients.describe(server)
  const secrets = store.secrets(server.id)
  const busy = state.busy === server.id
  const everywhere = server.enabled && server.spaces === 'all'
  const children: ExtensionView[] = [
    ...(withSwitch
      ? [
          {
            type: 'row' as const,
            children: [
              { type: 'text' as const, text: 'On in every space' },
              { type: 'button' as const, label: `${server.name} on in every space`, switch: true, pressed: everywhere, action: act('every', { server: server.id, on: !everywhere }) },
            ],
          },
        ]
      : []),
    ...(server.auth === 'oauth' && !local && deps.oauth ? signInViews(server, state, deps.oauth) : []),
    { type: 'text', text: local ? 'Runs on your Mac, as you:' : 'Reaches:', small: true, tone: 'muted' },
    { type: 'code', text: what, maxLines: 4 },
  ]
  // Its first turn-on, for a local server: asked here, in the card, since a row's switch can't ask.
  if (state.trust?.id === server.id) {
    children.push(
      {
        type: 'text',
        tone: 'warning',
        text: `Run ${server.name} on your Mac? Kothar runs the command above, as you, whenever an agent uses one of its tools. ${server.official ? `It’s from ${server.publisher ?? 'its maker'}.` : 'Its maker hasn’t checked it.'} Only turn on servers you trust.`,
      },
      {
        type: 'row',
        children: [
          { type: 'button', label: 'Turn on', variant: 'primary', action: act('trust', server.id) },
          { type: 'button', label: 'Cancel', variant: 'ghost', action: act('trustCancel', server.id) },
        ],
      },
    )
  }
  // A Test connection result shows by its button; the same error isn't said twice.
  const tested = state.message?.at === server.id && state.message.text === status.error
  children.push(...runtimeViews(server, deps))
  const oauth = server.auth === 'oauth' && server.transport !== 'stdio' ? deps.oauth : undefined
  const signedIn = !!oauth?.signedIn(server.id) && !oauth.signingIn(server.id)
  // The sign-in notice says it needs a sign-in; the connection's own words for that aren't said twice.
  if (status.error && !tested && !(oauth && status.state === 'needs-sign-in')) {
    children.push({ type: 'text', text: status.error, tone: status.state === 'needs-sign-in' ? 'warning' : 'error', small: true })
  }
  children.push({
    type: 'row',
    children: [
      { type: 'button', label: busy ? 'Testing…' : 'Test connection', disabled: busy, action: act('test', server.id) },
      ...(clients.running(server.id) ? [{ type: 'button' as const, label: 'Stop', variant: 'ghost' as const, action: act('stop', server.id) }] : []),
      ...(status.crashes > 0 || status.state === 'failed' ? [{ type: 'button' as const, label: 'Restart', variant: 'ghost' as const, action: act('restart', server.id) }] : []),
      {
        type: 'menu',
        label: `More for ${server.name}`,
        items: [
          // Signed in, signing in again or out are rare, so they wait here rather than beside Test connection.
          ...(signedIn
            ? [
                { label: 'Sign in again', action: act('signin', server.id) },
                { label: 'Sign out', action: act('signout', server.id) },
              ]
            : []),
          // Only a server the user added can be shared: one from a list is in that list already.
          ...(ownServer(server, deps) ? [{ label: 'Share…', action: act('share', server.id) }] : []),
          {
            label: 'Remove',
            danger: true,
            action: act('remove', server.id),
            confirm: { text: `Remove ${server.name}?`, body: 'Its settings and saved keys are deleted.', ok: 'Remove', danger: true },
          },
        ],
      },
    ],
  })
  if (state.sharing?.id === server.id) children.push(...shareViews(server, state.sharing))
  children.push(...messageAt(state, server.id), ...pickers(server, deps, tools.some((tool) => !!tool.ui?.resourceUri)))
  const secretNames = [...(server.secretEnv ?? []), ...(server.secretHeaders ?? [])]
  if (secretNames.length) {
    children.push({
      type: 'form',
      key: `secrets-${server.id}`,
      fields: secretNames.map((name) => ({
        name,
        label: name,
        placeholder: hint(secrets.env?.[name] ?? secrets.headers?.[name]) || 'Not set',
        hint: 'Blank keeps the saved one. Never sent to an engine.',
        mono: true,
      })),
      submit: { label: 'Save keys', action: `secrets:${server.id}` },
    })
    children.push(...messageAt(state, `secrets:${server.id}`))
  }
  if (tools.length) {
    children.push({
      type: 'card',
      title: counted(tools.length, 'tool'),
      open: false,
      children: [
        {
          type: 'list',
          items: tools.map((tool) => ({
            key: tool.name,
            label: tool.name,
            mono: true,
            ...(tool.description && { description: tool.description.split('\n')[0] }),
            ...(toolBadges(tool).length && { badges: toolBadges(tool) }),
          })),
        },
      ],
    })
  }
  return { type: 'card', title: server.name, open: true, children }
}

// A server the user added themselves (+ Add server, a paste, an import), not one picked from a list.
export const ownServer = (server: ServerConfig, deps: Pick<PageDeps, 'catalog'>) =>
  !server.catalogId || !deps.catalog().some((entry) => entry.id === server.catalogId)

// Where the wiki says how a shared server gets into the Marketplace.
export const SHARE_DOCS = 'https://kothar.sh/docs/build/servers/'

// Share, in the server's card: a description and who's sharing, then the file, with Save and Copy. Making it sends
// nothing: the file is only saved or copied when the user clicks.
function shareViews(server: ServerConfig, sharing: NonNullable<PageState['sharing']>): ExtensionView[] {
  const shared = sharing.shared
  if (!shared) {
    return [
      { type: 'text', text: `Share ${server.name} as a file anyone can add. Your keys stay out of it.`, small: true, tone: 'muted' },
      {
        type: 'form',
        key: `share-${server.id}`,
        fields: [
          { name: 'description', label: 'What it does', value: sharing.description ?? '', placeholder: 'One line, such as: Look up the weather for any city', ...(sharing.errors?.description && { error: sharing.errors.description }) },
          { name: 'author', label: 'Shared by', value: sharing.author ?? '', placeholder: 'Your name or GitHub username', ...(sharing.errors?.author && { error: sharing.errors.author }) },
        ],
        submit: { label: 'Make file', action: `share:${server.id}` },
        cancel: { label: 'Cancel', action: act('shareCancel', server.id) },
      },
    ]
  }
  const text = fileText(shared)
  const kept = shared.key ? `Your ${keyWords(keyLabel(shared.key))} isn’t in it: whoever adds it signs in with their own.` : 'It holds no keys.'
  const left = shared.left.length ? ` Also left out: ${shared.left.join(', ')}.` : ''
  return [
    { type: 'text', text: `${kept}${left}`, small: true, tone: 'muted' },
    { type: 'code', text, language: 'json', maxLines: 14 },
    {
      type: 'row',
      children: [
        { type: 'download', label: 'Save server.json', filename: 'server.json', text, mimeType: 'application/json' },
        { type: 'copy', label: 'Copy', text },
        { type: 'button', label: 'Done', variant: 'ghost', action: act('shareCancel', server.id) },
      ],
    },
    {
      type: 'row',
      children: [
        { type: 'text', text: 'To list it for everyone, send it to the Marketplace.', small: true, tone: 'muted' },
        { type: 'link', text: 'How', url: SHARE_DOCS },
      ],
    },
  ]
}

// What the tool list says of a tool: read-only, has an MCP App page, kept for its pages alone.
function toolBadges(tool: CachedTool) {
  return [
    ...(tool.annotations?.readOnlyHint ? [{ text: 'read-only', tone: 'muted' as const }] : []),
    ...(tool.ui?.resourceUri ? [{ text: 'app', tone: 'muted' as const }] : []),
    ...(tool.ui?.visibility && !tool.ui.visibility.includes('model') ? [{ text: 'app only', tone: 'muted' as const }] : []),
  ]
}

// Who may call the server's tools without asking, whether its apps show, and each space with its own switch (the row's
// switch is the default: on in every space). A space can switch it in its MCP tab too.
function pickers(server: ServerConfig, deps: PageDeps, hasApps: boolean): ExtensionView[] {
  const views: ExtensionView[] = [
    { type: 'text', text: 'Ask before calls', small: true, tone: 'muted' },
    {
      type: 'segmented',
      label: `Ask before ${server.name}'s calls`,
      value: server.approval,
      action: `approval:${server.id}`,
      options: APPROVALS.map((a) => ({ value: a.value, label: a.label, hint: a.hint })),
    },
    ...(hasApps
      ? ([
          { type: 'text', text: 'MCP Apps', small: true, tone: 'muted' },
          {
            type: 'segmented',
            label: `Show ${server.name}'s apps in chats`,
            value: server.apps === false ? 'hide' : 'show',
            action: `apps:${server.id}`,
            options: [
              { value: 'show', label: 'Show', hint: 'Pages show under their calls' },
              { value: 'hide', label: 'Don’t show', hint: 'Its calls show only their text' },
            ],
          },
        ] satisfies ExtensionView[])
      : []),
  ]
  const spaces = spacesOf(deps.host)
  if (spaces.length) {
    views.push({ type: 'text', text: 'Spaces', small: true, tone: 'muted' })
    views.push({
      type: 'list',
      label: 'Spaces',
      items: spaces.map((space): ExtensionListItem => {
        const on = server.enabled && (deps.onForSpace?.(server, space.id) ?? false)
        return {
          key: `space-${space.id}`,
          label: space.name,
          button: { label: `${server.name} in ${space.name}`, switch: true, pressed: on, action: act('space', { server: server.id, space: space.id, on: !on }) },
        }
      }),
    })
  }
  return views
}

// The sign-in method's name in the Add box's choice: short, as a segment is; the token's full name labels its field.
export const authChoice = (kind: AuthKind, entry: Pick<CatalogEntry, 'auth'>) =>
  kind === 'oauth' ? 'Sign in' : kind === 'none' ? 'No key' : /\bkey\b/i.test(entry.auth.token?.label ?? '') ? 'API key' : 'Access token'

// The Add box. Its pane's header names the server and who makes it, so the box doesn't again: what it does, what it
// runs, how it signs in (a choice, when there are several), and Add, the box's one primary button.
export function addCard(entry: CatalogEntry, auth: AuthKind, state: PageState): ExtensionView {
  const children: ExtensionView[] = [
    // Official is what most are, so it goes unsaid; one the maker didn't publish says so.
    ...(entry.official ? [] : [{ type: 'row' as const, children: [{ type: 'badge' as const, text: 'Community', tone: 'warning' as const, hint: `Shared by ${entry.publisher}, not its maker` }] }]),
    { type: 'text', text: entry.description },
    {
      type: 'code',
      text: entry.transport === 'stdio' ? maskedParts([entry.command!, ...(entry.args ?? []), ...(entry.folders ? ['<your folders>'] : [])]) : `${entry.transport.toUpperCase()} ${maskedParts([entry.url!])}`,
      maxLines: 3,
    },
  ]
  if (entry.auth.kinds.length > 1) {
    children.push({
      type: 'segmented',
      label: `How to sign in to ${entry.name}`,
      value: auth,
      action: 'auth',
      options: entry.auth.kinds.map((kind) => ({ value: kind, label: authChoice(kind, entry), ...(kind === 'token' && entry.auth.token && entry.auth.token.label !== authChoice(kind, entry) && { hint: entry.auth.token.label }) })),
    })
  }
  if (auth === 'oauth') {
    children.push({ type: 'text', tone: 'muted', small: true, text: 'You’ll sign in after adding it.' })
  }
  const fields = [
    ...(auth === 'token' && entry.auth.token
      ? [{ name: 'token', label: entry.auth.token.label, placeholder: 'Paste it here', mono: true, ...(entry.auth.token.help && { hint: entry.auth.token.help }) }]
      : []),
    ...(entry.folders ? [{ name: 'folders', label: 'Folders it may use (one path a line)', rows: 3, mono: true, placeholder: '/Users/you/Documents/notes' }] : []),
  ]
  children.push({
    type: 'form',
    key: `add-${entry.id}-${auth}`,
    fields,
    submit: { label: 'Add', action: 'add' },
    cancel: { label: 'Cancel', action: act('cancelAdd') },
    ...(errorAt(state, 'add') && { error: errorAt(state, 'add') }),
  })
  children.push({ type: 'text', text: OFF_NOTE, small: true, tone: 'muted' })
  return { type: 'card', title: `Add ${entry.name}`, open: true, children }
}

// What each action on the page does. Returns once done; the caller draws the page again.
export async function pageAction(action: ExtensionAction, state: PageState, deps: PageDeps) {
  const { store, clients, host } = deps
  const value = action.value
  const id = typeof value === 'string' ? value : undefined
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  state.message = undefined
  const test = async (server: ServerConfig) => {
    state.busy = server.id
    host.refresh()
    try {
      const { tools } = await clients.test(server)
      state.message = { tone: 'success', at: server.id, text: `Answered with ${counted(tools.length, 'tool')}${tools.length ? ': ' : ''}${tools.slice(0, 8).map((t) => t.name).join(', ')}${tools.length > 8 ? '…' : ''}` }
    } catch (error) {
      state.message = { tone: 'error', at: server.id, text: messageOf(error) }
    } finally {
      state.busy = undefined
    }
  }
  const change = async (server: ServerConfig, update: Partial<ServerConfig>) => {
    store.put({ ...server, ...update })
    if (clients.running(server.id)) await clients.reset(server.id)
  }
  const named = (key: string | undefined) => (key ? store.server(key) : undefined)
  // Turns a server on in every space, or in one. A local server's runtime is looked for first; one never turned on is
  // tested once, so its tools are known.
  const turnOn = async (server: ServerConfig, space?: string) => {
    const runtime = server.transport === 'stdio' ? await deps.runtimes?.check(server) : undefined
    if (runtime && runtime.state !== 'present') {
      const info = runtimeOf(server.command!)
      state.open = server.id
      state.message = { tone: 'warning', at: server.id, text: runtime.state === 'installing' ? `${info.label} is still installing.` : `It needs ${info.label} first. Install it, then turn it on.` }
      return
    }
    const first = !server.enabled
    if (space === undefined) await change(everySpace(server), { enabled: true })
    else {
      // Never on before: on in this space alone.
      if (first) store.put({ ...server, enabled: true, spaces: [] })
      deps.setForSpace?.(space, server.id, true)
    }
    const now = store.server(server.id) ?? server
    if (first && !clients.tools(server.id).length && server.auth !== 'oauth') await test(now)
  }
  // A local server's first turn-on waits for the user to say it may run on their Mac (the card asks).
  const gated = (server: ServerConfig, space?: string) => {
    if (server.transport !== 'stdio' || server.enabled) return false
    state.trust = { id: server.id, ...(space !== undefined && { space }) }
    state.open = server.id
    return true
  }
  // After a server is added: a local one's runtime is looked for, an own remote one is asked what it wants (nothing,
  // a sign-in or a token), and one that wants nothing is tested. The outcome is the server's message.
  const settle = async (server: ServerConfig, added: string) => {
    if (server.transport === 'stdio') {
      const found = await deps.runtimes?.check(server)
      if (found?.state === 'missing') {
        const info = runtimeOf(server.command!)
        state.message = { tone: 'warning', at: server.id, text: `${added} ${info.download ? `It needs ${info.label}, which isn’t on this Mac: install it before turning it on.` : `${maskedParts([server.command!])} isn’t on this Mac.`}` }
      }
      return
    }
    if (server.auth === 'oauth') return
    const found = !server.catalogId && deps.detect ? await deps.detect(server) : { kind: 'none' as const }
    if (found.kind === 'oauth') {
      store.put({ ...server, auth: 'oauth' })
      // Its card's notice offers Sign in, so the message only says it was added.
      state.message = { tone: 'normal', at: server.id, text: `${added} ${OFF_NOTE}` }
    } else if (found.kind === 'token') {
      const given = (server.secretHeaders ?? []).length > 0
      if (!given) store.put({ ...server, auth: 'token', secretHeaders: ['Authorization'] })
      state.message = given
        ? { tone: 'error', at: server.id, text: `${added} It refused the key you gave (HTTP 401). Check it under the keys below.` }
        : { tone: 'warning', at: server.id, text: `${added} It needs a token: paste it under Authorization below.` }
    } else if (found.kind === 'unreachable') {
      state.message = { tone: 'error', at: server.id, text: `${added} Can’t connect: ${found.reason}.` }
    } else {
      await test(server)
      if (state.message?.at === server.id && state.message.tone === 'success') state.message = { tone: 'success', at: server.id, text: `${added} Connected. ${state.message.text}` }
    }
  }

  switch (action.name) {
    case 'open':
      state.open = id
      return
    case 'close':
      state.open = undefined
      return
    case 'pick': {
      const entry = deps.catalog().find((e) => e.id === id)
      if (entry) state.adding = { entry: entry.id, auth: entry.auth.kinds[0]! }
      return
    }
    case 'auth':
      if (state.adding && (value === 'none' || value === 'token' || value === 'oauth')) state.adding.auth = value
      return
    case 'cancelAdd':
      state.adding = undefined
      return
    case 'pastePreview': {
      const text = String(record.text ?? '')
      try {
        state.paste = { text, drafts: parsePaste(text) }
      } catch (error) {
        state.paste = { text, drafts: [] }
        state.message = { tone: 'error', at: 'paste', text: messageOf(error) }
      }
      return
    }
    case 'pasteClear':
      state.paste = undefined
      state.pasteKey = (state.pasteKey ?? 0) + 1
      return
    case 'pasteDetails': {
      const draft = state.paste?.drafts[0]
      if (!draft || state.paste!.drafts.length !== 1) return
      try {
        const name = String(record.name ?? '').trim()
        if (!name) throw new Error('Give it a name')
        const next: Draft = { ...draft, name }
        if (typeof record.env === 'string') next.env = pairs(record.env, '=')
        if (typeof record.headers === 'string') next.headers = pairs(record.headers, ':')
        state.paste!.drafts = [next]
      } catch (error) {
        state.message = { tone: 'error', at: 'pasteDetails', text: messageOf(error) }
      }
      return
    }
    case 'pasteAdd': {
      const drafts = state.paste?.drafts ?? []
      if (!drafts.length) return
      const made = drafts.map((draft) => {
        const one = serverFromDraft(draft, store.servers().map((s) => s.id), host.now())
        store.put(one.server)
        if (one.secrets.env || one.secrets.headers) store.setSecrets(one.server.id, one.secrets)
        return one
      })
      state.paste = undefined
      state.pasteKey = (state.pasteKey ?? 0) + 1
      state.justAdded = made.map((one) => one.server.id)
      const first = made[0]!
      state.open = first.server.id
      const unset = first.unset.length ? ` Set ${first.unset.join(', ')} under its keys.` : ''
      const added = `${made.length === 1 ? 'Added.' : `Added ${made.length} servers.`}${unset}`
      state.message = { tone: 'normal', at: first.server.id, text: `${added} ${OFF_NOTE}` }
      host.refresh()
      for (const one of made) {
        const before: PageState['message'] = state.message
        await settle(one.server, added)
        // Only the first server's outcome is the message; the others show theirs on their rows.
        if (one !== first) state.message = before
      }
      return
    }
    case 'importOpen':
      state.importing = { picked: {} }
      return
    case 'importClose':
      state.importing = undefined
      return
    case 'importDismiss':
      deps.imports?.dismiss()
      state.importing = undefined
      return
    case 'importToggle': {
      if (!state.importing || !id || !deps.imports) return
      const one = deps.imports.find().find((f) => f.key === id)
      if (!one) return
      const dup = store.servers().some((server) => sameServer(one.draft, server))
      state.importing.picked[id] = !(state.importing.picked[id] ?? !dup)
      return
    }
    case 'importRun': {
      if (!state.importing || !deps.imports) return
      const picked = state.importing.picked
      const before = store.servers()
      const chosen = deps.imports.find().filter((one) => picked[one.key] ?? !before.some((server) => sameServer(one.draft, server)))
      if (!chosen.length) return
      const made = chosen.map((one) => {
        const made = serverFromDraft(one.draft, store.servers().map((s) => s.id), host.now())
        // Kept as where it came from, so the row says so.
        made.server.publisher = one.app
        store.put(made.server)
        if (made.secrets.env || made.secrets.headers) store.setSecrets(made.server.id, made.secrets)
        return made
      })
      state.importing = undefined
      state.justAdded = made.map((one) => one.server.id)
      state.open = made[0]!.server.id
      const unset = made.flatMap((one) => one.unset)
      const added = `Imported ${made.length === 1 ? `${made[0]!.server.name}` : `${made.length} servers`}.${unset.length ? ` Set ${unset.join(', ')} under their keys.` : ''}`
      state.message = { tone: 'normal', at: made[0]!.server.id, text: `${added} ${OFF_NOTE}` }
      host.refresh()
      for (const one of made) {
        const kept: PageState['message'] = state.message
        await settle(one.server, added)
        if (one !== made[0]) state.message = kept
      }
      return
    }
    case 'install': {
      const server = named(id)
      if (!server || !deps.runtimes) return
      // Returns at once; the row shows its progress and the page draws again as it goes.
      void deps.runtimes.install(server).finally(() => host.refresh())
      return
    }
    case 'recheck': {
      const server = named(id)
      if (server) await deps.runtimes?.recheck(server)
      return
    }
    case 'add': {
      const entry = state.adding && deps.catalog().find((e) => e.id === state.adding!.entry)
      if (!entry) return
      try {
        const folders = String(record.folders ?? '').split('\n').map((f) => f.trim()).filter(Boolean)
        const made = serverFromEntry(entry, { auth: state.adding!.auth, token: String(record.token ?? ''), folders }, store.servers().map((s) => s.id), host.now())
        store.put(made.server)
        if (made.secrets) store.setSecrets(made.server.id, made.secrets)
        state.adding = undefined
        state.open = made.server.id
        state.message = { tone: 'normal', at: made.server.id, text: `Added. ${OFF_NOTE}` }
        await settle(made.server, 'Added.')
      } catch (error) {
        state.message = { tone: 'error', at: 'add', text: messageOf(error) }
      }
      return
    }
    // The row's switch: on in every space, or off in every space (each space can still turn it on for itself).
    case 'every': {
      const server = named(String(record.server ?? ''))
      if (!server) return
      if (record.on !== true) {
        // Back to the spaces picked one by one before (none if there were none).
        await change(pickedSpaces(server), {})
        return
      }
      if (gated(server)) return
      await turnOn(server)
      return
    }
    // A space's switch in the server's options.
    case 'space': {
      const server = named(String(record.server ?? ''))
      const space = String(record.space ?? '')
      if (!server || !space) return
      if (record.on !== true) {
        if (server.enabled) deps.setForSpace?.(space, server.id, false)
        return
      }
      if (gated(server, space)) return
      await turnOn(server, space)
      return
    }
    case 'trust': {
      const server = named(id)
      const pending = state.trust
      state.trust = undefined
      if (server && pending?.id === server.id) await turnOn(server, pending.space)
      return
    }
    case 'trustCancel':
      state.trust = undefined
      return
    case 'test': {
      const server = named(id)
      if (!server) return
      await test(server)
      // An own remote server that turns out to want a sign-in gets the Sign in button.
      if (server.transport !== 'stdio' && !server.catalogId && server.auth !== 'oauth' && clients.status(server.id).state === 'needs-sign-in' && deps.detect) {
        if ((await deps.detect(server)).kind === 'oauth') {
          store.put({ ...server, auth: 'oauth' })
          // Its card's notice now offers Sign in.
          state.message = undefined
        }
      }
      return
    }
    case 'stop':
      if (id) await clients.stop(id)
      return
    case 'restart':
      if (id) await clients.reset(id)
      return
    case 'signin': {
      const server = named(id)
      if (!server || !deps.oauth) return
      const done = () => {
        const { [server.id]: _, ...rest } = state.signing ?? {}
        state.signing = rest
      }
      // Opening the browser can take a moment (the server is asked where its sign-in page is), so it says so at once.
      state.busy = `signin:${server.id}`
      host.refresh()
      try {
        // Returns once the browser is open; the rest happens when the user comes back.
        const started = await deps.oauth.signIn(server)
        state.signing = { ...state.signing, [server.id]: host.now().getTime() }
        void started.done
          .then(async () => {
            done()
            await clients.reset(server.id)
            await test(server)
            // Signed in is said by the card itself; only a test that failed has more to say.
            if (state.message?.at === server.id && state.message.tone === 'success') state.message = undefined
          })
          .catch((error) => {
            done()
            const text = signInError(error, server.name)
            if (text) state.message = { tone: 'error', at: `signin:${server.id}`, text }
          })
          .finally(() => host.refresh())
      } catch (error) {
        const text = signInError(error, server.name)
        if (text) state.message = { tone: 'error', at: `signin:${server.id}`, text }
      } finally {
        if (state.busy === `signin:${server.id}`) state.busy = undefined
      }
      return
    }
    case 'cancelSignin':
      if (id) deps.oauth?.signingIn(id)?.cancel()
      return
    case 'signout': {
      const server = named(id)
      if (!server || !deps.oauth) return
      deps.oauth.signOut(server)
      await clients.reset(server.id)
      state.message = { tone: 'normal', at: server.id, text: 'Signed out.' }
      return
    }
    case 'approval': {
      const server = named(String(record.id ?? ''))
      const approval = record.value
      if (server && (approval === 'ask' || approval === 'reads' || approval === 'all')) store.put({ ...server, approval })
      return
    }
    case 'share':
      if (!id || !store.server(id)) return
      state.open = id
      // The same server starts from what it was given; another keeps only who's sharing.
      state.sharing = { id, ...(state.shareDraft && { author: state.shareDraft.author, ...(state.shareDraft.id === id && { description: state.shareDraft.description }) }) }
      return
    case 'shareCancel':
      if (state.sharing?.id === id) state.sharing = undefined
      return
    case 'remove':
      if (!id) return
      if (state.sharing?.id === id) state.sharing = undefined
      await clients.reset(id)
      store.remove(id)
      if (state.open === id) state.open = undefined
      return
    default:
      if (action.name.startsWith('approval:')) {
        const server = named(action.name.slice('approval:'.length))
        if (server && (value === 'ask' || value === 'reads' || value === 'all')) store.put({ ...server, approval: value })
        return
      }
      if (action.name.startsWith('apps:')) {
        const server = named(action.name.slice('apps:'.length))
        if (server && (value === 'show' || value === 'hide')) store.put({ ...server, apps: value === 'show' })
        return
      }
      if (action.name.startsWith('share:')) {
        const server = named(action.name.slice('share:'.length))
        if (!server) return
        const description = typeof record.description === 'string' ? record.description.trim() : ''
        const author = typeof record.author === 'string' ? record.author.trim() : ''
        const errors = {
          ...(!description ? { description: 'Say what it does in a few words' } : description.length > 200 && { description: 'Keep it under 200 characters' }),
          ...(!author ? { author: 'Say who’s sharing it' } : author.length > 60 && { author: 'Keep it under 60 characters' }),
        }
        if (Object.keys(errors).length) {
          state.sharing = { id: server.id, description, author, errors }
          return
        }
        const shared = shareFile(server, { description, author, secrets: store.secrets(server.id), home: deps.home ?? '' })
        state.sharing = { id: server.id, description, author, shared }
        state.shareDraft = { id: server.id, description, author }
        return
      }
      if (action.name.startsWith('secrets:')) {
        const server = named(action.name.slice('secrets:'.length))
        if (!server) return
        const given = Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '')
        const env = Object.fromEntries(given.filter(([name]) => server.secretEnv?.includes(name)).map(([n, v]) => [n, v.trim()]))
        // A bare token pasted for Authorization is sent as a Bearer one, as servers expect.
        const headers = Object.fromEntries(
          given
            .filter(([name]) => server.secretHeaders?.includes(name))
            .map(([n, v]) => [n, n.toLowerCase() === 'authorization' && !/\s/.test(v.trim()) ? `Bearer ${v.trim()}` : v.trim()]),
        )
        const saved = store.secrets(server.id)
        store.setSecrets(server.id, { env: { ...saved.env, ...env }, headers: { ...saved.headers, ...headers } })
        if (clients.running(server.id)) await clients.reset(server.id)
        state.message = { tone: 'success', at: `secrets:${server.id}`, text: given.length ? `Saved ${given.length} key${given.length === 1 ? '' : 's'}.` : 'Nothing changed.' }
      }
  }
}
