// Settings → MCP servers: the user's servers (status, on/off, what each runs, who may call its tools
// without asking, which spaces, its secrets, Test connection). Adding them (the catalog, a paste box, importing from
// other apps) is the Tools tab's (market.ts), drawn with the cards and boxes here.
// What a page is showing (a picked entry, an open server, a paste) is its PageState, kept between renders; what each click
// does to it is in settings-actions.ts.
import type { ExtensionAction, ExtensionHost, ExtensionListItem, ExtensionTone, ExtensionView } from '@kothar/extension-api'
import { sameServer } from './add-servers.ts'
import type { CatalogEntry } from './catalog.ts'
import type { Clients, State } from './clients.ts'
import type { Detected } from './detect.ts'
import { ticked, type Found } from './imports.ts'
import type { OAuth } from './oauth.ts'
import { counted } from './names.ts'
import { maskedParts, secretName } from './masking.ts'
import { NO_SERVERS } from './panel.ts'
import { kindOf, linesOf, type Draft } from './paste.ts'
import { runtimeOf, type Runtimes } from './runtime.ts'
import { onAnywhere } from './server-scope.ts'
import { fileText, keyLabel, keyWords, type Shared } from './share.ts'
import { hint, type Approval, type AuthKind, type CachedTool, type ServerConfig, type Store } from './store.ts'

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
export const OFF_NOTE = 'It stays off until you turn it on.'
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
  const children: ExtensionView[] = damagedNotices(store)
  const on = servers.filter(onAnywhere)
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
    empty: NO_SERVERS,
    // One row a server: its name, a line under it saying where it's on and what it has (or what it needs first), and
    // one switch, On in every space. Clicking the row opens its options, where each space can be switched apart.
    items: servers.map((server): ExtensionListItem => {
      const status = clients.status(server.id)
      const need = needOf(server, deps, state)
      const everywhere = server.enabled && server.spaces === 'all'
      return {
        key: server.id,
        label: server.name,
        dot: need ? (need.tone ?? 'warning') : status.state === 'failed' ? 'error' : !onAnywhere(server) ? 'faint' : status.state === 'stopped' ? 'faint' : TONES[status.state],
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

// A servers or keys file that was damaged and moved aside, until dismissed; or one that can't be read just now.
const damagedNotices = (store: Store): ExtensionView[] => [
  ...(store.unreadable() ? [{ type: 'notice' as const, tone: 'warning' as const, text: 'Kothar can’t read your saved MCP servers or their keys just now. Nothing was changed.' }] : []),
  ...store.damaged.all().map((note, i): ExtensionView => ({
    type: 'notice',
    tone: 'warning',
    text: note.text,
    // One Dismiss, under the last, for them all.
    ...(i === store.damaged.all().length - 1 && { buttons: [{ type: 'button' as const, label: 'Dismiss', action: act('dismissDamaged') }] }),
  })),
]

// A remote server's connected state reads "Connected", a failed one "Can't connect"; a local one runs or fails.
const wordOf = (server: ServerConfig, state: State) =>
  server.transport === 'stdio' ? WORDS[state] : state === 'connected' ? 'Connected' : state === 'failed' ? 'Can’t connect' : WORDS[state]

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
  const chosen = found.filter((one) => ticked(one, servers, picked))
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

// Whether adding it asks for nothing: no key, no sign-in, no choice between them, and no folders.
const addsAsIs = (entry: CatalogEntry) => entry.auth.kinds.every((kind) => kind === 'none') && !entry.folders

// How to add a server. Its pane's header names it and who makes it, so this doesn't again: what it does, what it runs,
// how it signs in (a choice, when there are several), and Add, the one primary button. One with nothing to fill in has
// a plain Add button, which the Marketplace puts at the top of the page, as every other type's Install.
export function addViews(entry: CatalogEntry, auth: AuthKind, state: PageState): ExtensionView[] {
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
  const error = errorAt(state, 'add')
  const note: ExtensionView = { type: 'text', text: OFF_NOTE, small: true, tone: 'muted' }
  if (addsAsIs(entry)) {
    return [{ type: 'button', label: 'Add', variant: 'primary', action: act('add') }, ...(error ? [{ type: 'notice' as const, tone: 'error' as const, text: error }] : []), ...children, note]
  }
  children.push({
    type: 'form',
    key: `add-${entry.id}-${auth}`,
    fields,
    submit: { label: 'Add', action: 'add' },
    cancel: { label: 'Cancel', action: act('cancelAdd') },
    ...(error && { error }),
  })
  return [{ type: 'card', title: `Add ${entry.name}`, open: true, children: [...children, note] }]
}
