// What each click on an MCP servers page does: Settings → MCP servers, and the Marketplace's Tools tab, which draws the
// same cards. The pages themselves are settings-view.ts; a click changes the PageState and what's saved, and the caller
// draws the page again.
import type { ExtensionAction } from '@kothar/extension-api'
import { addDraft, saveNew } from './add-servers.ts'
import { serverFromEntry } from './catalog.ts'
import { ticked } from './imports.ts'
import { maskedParts } from './masking.ts'
import { counted } from './names.ts'
import { pairs, parsePaste, type Draft } from './paste.ts'
import { runtimeOf } from './runtime.ts'
import { OFF_NOTE, type PageDeps, type PageState } from './settings-view.ts'
import { shareFile } from './share.ts'
import { everySpace, pickedSpaces, type Approval, type ServerConfig, type Store } from './store.ts'
import { messageOf } from './util.ts'

type Page = { state: PageState; deps: PageDeps }
// A click's value: as it came, as an id when it's text, and by name when it's a form's or a switch's.
type Given = { value: ExtensionAction['value']; id: string | undefined; record: Record<string, unknown> }
type Run = (page: Page, given: Given) => void | Promise<void>

/** Does what the action says. Returns once done. */
export async function pageAction(action: ExtensionAction, state: PageState, deps: PageDeps) {
  const { value } = action
  const given: Given = {
    value,
    id: typeof value === 'string' ? value : undefined,
    record: value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {},
  }
  state.message = undefined
  const page = { state, deps }
  if (Object.hasOwn(ACTIONS, action.name)) return ACTIONS[action.name]!(page, given)
  // A form or picker names its server in the action: secrets:github.
  const colon = action.name.indexOf(':')
  const kind = action.name.slice(0, colon)
  if (colon < 0 || !Object.hasOwn(SERVER_ACTIONS, kind)) return
  const server = deps.store.server(action.name.slice(colon + 1))
  if (server) await SERVER_ACTIONS[kind]!(page, server, given)
}

const ACTIONS: Record<string, Run> = {
  open: ({ state }, { id }) => void (state.open = id),
  close: ({ state }) => void (state.open = undefined),
  dismissDamaged: ({ deps }) => deps.store.damaged.dismiss(),

  // Adding one from the catalog.
  pick({ state, deps }, { id }) {
    const entry = deps.catalog().find((e) => e.id === id)
    if (entry) state.adding = { entry: entry.id, auth: entry.auth.kinds[0]! }
  },
  auth({ state }, { value }) {
    if (state.adding && (value === 'none' || value === 'token' || value === 'oauth')) state.adding.auth = value
  },
  cancelAdd: ({ state }) => void (state.adding = undefined),
  add: addFromCatalog,

  // Adding your own: the paste box.
  pastePreview({ state }, { record }) {
    const text = String(record.text ?? '')
    try {
      state.paste = { text, drafts: parsePaste(text) }
    } catch (error) {
      state.paste = { text, drafts: [] }
      state.message = { tone: 'error', at: 'paste', text: messageOf(error) }
    }
  },
  pasteClear: ({ state }) => clearPaste(state),
  pasteDetails: editPaste,
  async pasteAdd(page) {
    const { state, deps } = page
    const drafts = state.paste?.drafts ?? []
    if (!drafts.length) return
    const made = drafts.map((draft) => addDraft(deps.store, draft, deps.host.now()))
    clearPaste(state)
    const { unset } = made[0]!
    await showAdded(page, made, `${made.length === 1 ? 'Added.' : `Added ${made.length} servers.`}${unset.length ? ` Set ${unset.join(', ')} under its keys.` : ''}`)
  },

  // Adding from other apps: the import list.
  importOpen: ({ state }) => void (state.importing = { picked: {} }),
  importClose: ({ state }) => void (state.importing = undefined),
  importDismiss({ state, deps }) {
    deps.imports?.dismiss()
    state.importing = undefined
  },
  importToggle({ state, deps }, { id }) {
    const one = state.importing && id ? deps.imports?.find().find((found) => found.key === id) : undefined
    if (one) state.importing!.picked[one.key] = !ticked(one, deps.store.servers(), state.importing!.picked)
  },
  async importRun(page) {
    const { state, deps } = page
    if (!state.importing || !deps.imports) return
    const { picked } = state.importing
    const servers = deps.store.servers()
    const chosen = deps.imports.find().filter((one) => ticked(one, servers, picked))
    if (!chosen.length) return
    // Kept as where it came from, so the row says so.
    const made = chosen.map((one) => addDraft(deps.store, one.draft, deps.host.now(), { publisher: one.app }))
    state.importing = undefined
    const unset = made.flatMap((one) => one.unset)
    await showAdded(page, made, `Imported ${made.length === 1 ? made[0]!.server.name : `${made.length} servers`}.${unset.length ? ` Set ${unset.join(', ')} under their keys.` : ''}`)
  },

  // A local server's runtime.
  install({ deps }, { id }) {
    const server = named(deps.store, id)
    // Returns at once; the row shows its progress and the page draws again as it goes.
    if (server && deps.runtimes) void deps.runtimes.install(server).finally(() => deps.host.refresh())
  },
  async recheck({ deps }, { id }) {
    const server = named(deps.store, id)
    if (server) await deps.runtimes?.recheck(server)
  },

  // Turning on and off. The row's switch: on in every space, or off in every space (each space can still turn it on for
  // itself).
  async every(page, { record }) {
    const server = named(page.deps.store, String(record.server ?? ''))
    if (!server) return
    // Off goes back to the spaces picked one by one before (none if there were none).
    if (record.on !== true) await change(page, pickedSpaces(server))
    else if (!waitsForTrust(page, server)) await turnOn(page, server)
  },
  // A space's switch in the server's options.
  async space(page, { record }) {
    const server = named(page.deps.store, String(record.server ?? ''))
    const space = String(record.space ?? '')
    if (!server || !space) return
    if (record.on !== true) {
      if (server.enabled) page.deps.setForSpace?.(space, server.id, false)
    } else if (!waitsForTrust(page, server, space)) await turnOn(page, server, space)
  },
  async trust(page, { id }) {
    const server = named(page.deps.store, id)
    const pending = page.state.trust
    page.state.trust = undefined
    if (server && pending?.id === server.id) await turnOn(page, server, pending.space)
  },
  trustCancel: ({ state }) => void (state.trust = undefined),

  // Its connection.
  async test(page, { id }) {
    const { state, deps } = page
    const server = named(deps.store, id)
    if (!server) return
    await test(page, server)
    // An own remote server that turns out to want a sign-in gets the Sign in button.
    if (server.transport === 'stdio' || server.catalogId || server.auth === 'oauth' || deps.clients.status(server.id).state !== 'needs-sign-in' || !deps.detect) return
    if ((await deps.detect(server)).kind !== 'oauth') return
    deps.store.put({ ...server, auth: 'oauth' })
    // Its card's notice now offers Sign in.
    state.message = undefined
  },
  async stop({ deps }, { id }) {
    if (id) await deps.clients.stop(id)
  },
  async restart({ deps }, { id }) {
    if (id) await deps.clients.reset(id)
  },

  signin: signIn,
  cancelSignin({ deps }, { id }) {
    if (id) deps.oauth?.signingIn(id)?.cancel()
  },
  async signout({ state, deps }, { id }) {
    const server = named(deps.store, id)
    if (!server || !deps.oauth) return
    deps.oauth.signOut(server)
    await deps.clients.reset(server.id)
    state.message = { tone: 'normal', at: server.id, text: 'Signed out.' }
  },

  approval({ deps }, { record }) {
    const server = named(deps.store, String(record.id ?? ''))
    if (server && isApproval(record.value)) deps.store.put({ ...server, approval: record.value })
  },
  share({ state, deps }, { id }) {
    if (!id || !deps.store.server(id)) return
    state.open = id
    // The same server starts from what it was given; another keeps only who's sharing.
    state.sharing = { id, ...(state.shareDraft && { author: state.shareDraft.author, ...(state.shareDraft.id === id && { description: state.shareDraft.description }) }) }
  },
  shareCancel({ state }, { id }) {
    if (state.sharing?.id === id) state.sharing = undefined
  },
  async remove({ state, deps }, { id }) {
    if (!id) return
    if (state.sharing?.id === id) state.sharing = undefined
    await deps.clients.remove(id)
    deps.store.remove(id)
    if (state.open === id) state.open = undefined
  },
}

// The ones that name their server in the action (approval:github).
const SERVER_ACTIONS: Record<string, (page: Page, server: ServerConfig, given: Given) => void | Promise<void>> = {
  approval({ deps }, server, { value }) {
    if (isApproval(value)) deps.store.put({ ...server, approval: value })
  },
  apps({ deps }, server, { value }) {
    if (value === 'show' || value === 'hide') deps.store.put({ ...server, apps: value === 'show' })
  },
  share: makeSharedFile,
  secrets: saveKeys,
}

const isApproval = (value: unknown): value is Approval => value === 'ask' || value === 'reads' || value === 'all'
const named = (store: Store, id: string | undefined) => (id ? store.server(id) : undefined)

// The paste box empty again: a new key starts the form over.
const clearPaste = (state: PageState) => {
  state.paste = undefined
  state.pasteKey = (state.pasteKey ?? 0) + 1
}

// The paste preview's Edit details fold, for the one server in it.
function editPaste({ state }: Page, { record }: Given) {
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
}

// The servers a paste or an import just added: opens the first and says so (`added`), then finds out what each needs.
async function showAdded(page: Page, made: { server: ServerConfig }[], added: string) {
  const { state, deps } = page
  const first = made[0]!.server
  state.justAdded = made.map((one) => one.server.id)
  state.open = first.id
  state.message = { tone: 'normal', at: first.id, text: `${added} ${OFF_NOTE}` }
  deps.host.refresh()
  for (const { server } of made) {
    const before: PageState['message'] = state.message
    await settle(page, server, added)
    // Only the first server's outcome is the message; the others show theirs on their rows.
    if (server !== first) state.message = before
  }
}

async function addFromCatalog(page: Page, { record }: Given) {
  const { state, deps } = page
  const entry = state.adding && deps.catalog().find((e) => e.id === state.adding!.entry)
  if (!entry) return
  try {
    const folders = String(record.folders ?? '').split('\n').map((f) => f.trim()).filter(Boolean)
    const made = serverFromEntry(entry, { auth: state.adding!.auth, token: String(record.token ?? ''), folders }, deps.store.servers().map((s) => s.id), deps.host.now())
    saveNew(deps.store, made)
    state.adding = undefined
    state.open = made.server.id
    state.message = { tone: 'normal', at: made.server.id, text: `Added. ${OFF_NOTE}` }
    await settle(page, made.server, 'Added.')
  } catch (error) {
    state.message = { tone: 'error', at: 'add', text: messageOf(error) }
  }
}

// After a server is added: a local one's runtime is looked for, an own remote one is asked what it wants (nothing,
// a sign-in or a token), and one that wants nothing is tested. The outcome is the server's message.
async function settle(page: Page, server: ServerConfig, added: string) {
  const { state, deps } = page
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
    deps.store.put({ ...server, auth: 'oauth' })
    // Its card's notice offers Sign in, so the message only says it was added.
    state.message = { tone: 'normal', at: server.id, text: `${added} ${OFF_NOTE}` }
  } else if (found.kind === 'token') {
    const given = (server.secretHeaders ?? []).length > 0
    if (!given) deps.store.put({ ...server, auth: 'token', secretHeaders: ['Authorization'] })
    state.message = given
      ? { tone: 'error', at: server.id, text: `${added} It refused the key you gave (HTTP 401). Check it under the keys below.` }
      : { tone: 'warning', at: server.id, text: `${added} It needs a token: paste it under Authorization below.` }
  } else if (found.kind === 'unreachable') {
    state.message = { tone: 'error', at: server.id, text: `${added} Can’t connect: ${found.reason}.` }
  } else {
    await test(page, server)
    if (state.message?.at === server.id && state.message.tone === 'success') state.message = { tone: 'success', at: server.id, text: `${added} Connected. ${state.message.text}` }
  }
}

// Test connection, with the result as the server's message.
async function test({ state, deps }: Page, server: ServerConfig) {
  state.busy = server.id
  deps.host.refresh()
  try {
    const { tools } = await deps.clients.test(server)
    state.message = { tone: 'success', at: server.id, text: `Answered with ${counted(tools.length, 'tool')}${tools.length ? ': ' : ''}${tools.slice(0, 8).map((t) => t.name).join(', ')}${tools.length > 8 ? '…' : ''}` }
  } catch (error) {
    state.message = { tone: 'error', at: server.id, text: messageOf(error) }
  } finally {
    state.busy = undefined
  }
}

// Saves a server's changed settings; a running one starts again with them when it's next needed, and one that's starting
// starts over.
async function change({ deps }: Page, server: ServerConfig) {
  deps.store.put(server)
  if (deps.clients.active(server.id)) await deps.clients.reset(server.id)
}

// A local server's first turn-on waits for the user to say it may run on their Mac (the card asks).
function waitsForTrust({ state }: Page, server: ServerConfig, space?: string) {
  if (server.transport !== 'stdio' || server.enabled) return false
  state.trust = { id: server.id, ...(space !== undefined && { space }) }
  state.open = server.id
  return true
}

// Turns a server on in every space, or in one. A local server's runtime is looked for first; one never turned on is
// tested once, so its tools are known.
async function turnOn(page: Page, server: ServerConfig, space?: string) {
  const { state, deps } = page
  const runtime = server.transport === 'stdio' ? await deps.runtimes?.check(server) : undefined
  if (runtime && runtime.state !== 'present') {
    const info = runtimeOf(server.command!)
    state.open = server.id
    state.message = { tone: 'warning', at: server.id, text: runtime.state === 'installing' ? `${info.label} is still installing.` : `It needs ${info.label} first. Install it, then turn it on.` }
    return
  }
  const first = !server.enabled
  if (space === undefined) await change(page, { ...everySpace(server), enabled: true })
  else {
    // Never on before: on in this space alone.
    if (first) deps.store.put({ ...server, enabled: true, spaces: [] })
    deps.setForSpace?.(space, server.id, true)
  }
  const now = deps.store.server(server.id) ?? server
  if (first && !deps.clients.tools(server.id).length && server.auth !== 'oauth') await test(page, now)
}

// Returns once the browser is open; the rest happens when the user comes back.
async function signIn(page: Page, { id }: Given) {
  const { state, deps } = page
  const server = named(deps.store, id)
  if (!server || !deps.oauth) return
  const at = `signin:${server.id}`
  const failed = (error: unknown) => {
    const text = signInError(error, server.name)
    if (text) state.message = { tone: 'error', at, text }
  }
  const done = () => {
    const { [server.id]: _, ...rest } = state.signing ?? {}
    state.signing = rest
  }
  // Opening the browser can take a moment (the server is asked where its sign-in page is), so it says so at once.
  state.busy = at
  deps.host.refresh()
  try {
    const started = await deps.oauth.signIn(server)
    state.signing = { ...state.signing, [server.id]: deps.host.now().getTime() }
    void started.done
      .then(async () => {
        done()
        await deps.clients.reset(server.id)
        await test(page, server)
        // Signed in is said by the card itself; only a test that failed has more to say.
        if (state.message?.at === server.id && state.message.tone === 'success') state.message = undefined
      })
      .catch((error) => {
        done()
        failed(error)
      })
      .finally(() => deps.host.refresh())
  } catch (error) {
    failed(error)
  } finally {
    if (state.busy === at) state.busy = undefined
  }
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

// Share's form: makes the file from what was typed, or says what's missing.
function makeSharedFile({ state, deps }: Page, server: ServerConfig, { record }: Given) {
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
  const shared = shareFile(server, { description, author, secrets: deps.store.secrets(server.id), home: deps.home ?? '' })
  state.sharing = { id: server.id, description, author, shared }
  state.shareDraft = { id: server.id, description, author }
}

// The Keys form: saves the ones typed; a blank one keeps what's saved.
async function saveKeys({ state, deps }: Page, server: ServerConfig, { record }: Given) {
  const given = Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '')
  const env = Object.fromEntries(given.filter(([name]) => server.secretEnv?.includes(name)).map(([n, v]) => [n, v.trim()]))
  // A bare token pasted for Authorization is sent as a Bearer one, as servers expect.
  const headers = Object.fromEntries(
    given
      .filter(([name]) => server.secretHeaders?.includes(name))
      .map(([n, v]) => [n, n.toLowerCase() === 'authorization' && !/\s/.test(v.trim()) ? `Bearer ${v.trim()}` : v.trim()]),
  )
  const saved = deps.store.secrets(server.id)
  deps.store.setSecrets(server.id, { env: { ...saved.env, ...env }, headers: { ...saved.headers, ...headers } })
  if (given.length) await deps.clients.reset(server.id)
  state.message = { tone: 'success', at: `secrets:${server.id}`, text: given.length ? `Saved ${given.length} key${given.length === 1 ? '' : 's'}.` : 'Nothing changed.' }
}
