// Which saved accounts Usage limits moves through, and in what order: per engine, kept in the extension's storage
// (rotation.json) and set on its Settings page. An engine with nothing saved rotates through every signed-in account,
// in the order Settings → Engines → Accounts lists them.
import type { ExtensionAccount, ExtensionAccounts, ExtensionHost, ExtensionView } from '@kothar/extension-api'

export const ROTATION_FILE = 'rotation.json'
const ACCOUNTS_LINK = 'kothar:settings/engines#section-accounts'
// Engines with saved accounts that ship with Kothar; any other comes from the chats that run on it.
const STOCK_ENGINES = ['claude-code', 'codex', 'opencode', 'pi']
const ENGINE_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'pi',
  antigravity: 'Antigravity',
}
export const engineName = (engine: string) => ENGINE_NAMES[engine] ?? engine

// order: account ids, first tried first. off: ids left out of the rotation.
export type EngineRotation = { order: string[]; off: string[] }
export type Rotation = Record<string, EngineRotation>

export function readRotation(host: Pick<ExtensionHost, 'storage'>): Rotation {
  try {
    const saved: unknown = JSON.parse(host.storage.read(ROTATION_FILE) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
    return Object.fromEntries(
      Object.entries(saved as Record<string, { order?: unknown; off?: unknown }>).map(([engine, entry]) => [engine, { order: ids(entry?.order), off: ids(entry?.off) }]),
    )
  } catch {
    return {}
  }
}

const writeRotation = (host: Pick<ExtensionHost, 'storage'>, rotation: Rotation) =>
  host.storage.write(ROTATION_FILE, `${JSON.stringify(rotation, null, 2)}\n`)

/** The engine's accounts in rotation order (saved order first, then any added since, as listed), each with whether it's in. */
export function ordered(accounts: ExtensionAccount[], entry: EngineRotation | undefined) {
  const byId = new Map(accounts.map((account) => [account.id, account]))
  const first = (entry?.order ?? []).flatMap((id) => byId.get(id) ?? [])
  const rest = accounts.filter((account) => !first.includes(account))
  return [...first, ...rest].map((account) => ({ account, on: !(entry?.off ?? []).includes(account.id) }))
}

/** The accounts a usage limit can move to, in order: in the rotation and signed in. */
export const ringFor = (accounts: ExtensionAccount[], entry: EngineRotation | undefined) =>
  ordered(accounts, entry).filter(({ account, on }) => on && account.signedIn !== false).map(({ account }) => account)

// Every engine that has saved accounts: the stock ones and any a chat runs on.
export function savedAccounts(host: Pick<ExtensionHost, 'accounts' | 'chats'>): ExtensionAccounts[] {
  const engines = [...new Set([...STOCK_ENGINES, ...host.chats().map((chat) => chat.engine)])]
  return engines.flatMap((engine) => {
    const saved = host.accounts(engine)
    return saved?.accounts.length ? [saved] : []
  })
}

/**
 * The names typed in the old "Accounts to rotate through" box, as each engine's order: the accounts named, in that
 * order, and the rest left out. Names that match no account are dropped, and an engine none match keeps every account.
 */
export function fromNames(text: string, all: ExtensionAccounts[]): Rotation {
  const wanted = text.split(/[\n,]/).map((name) => name.trim().toLowerCase()).filter(Boolean)
  if (!wanted.length) return {}
  return Object.fromEntries(
    all.flatMap(({ engine, accounts }) => {
      const named = wanted.flatMap((want) => accounts.find((a) => a.id.toLowerCase() === want || a.name.toLowerCase() === want) ?? [])
      const order = [...new Set(named.map((a) => a.id))]
      return order.length ? [[engine, { order, off: accounts.filter((a) => !order.includes(a.id)).map((a) => a.id) }]] : []
    }),
  )
}

/**
 * Saves the old box's names as the rotation, unless a rotation is saved already. False while there are no saved
 * accounts to match them to yet.
 */
export function adoptNames(host: Pick<ExtensionHost, 'storage' | 'accounts' | 'chats'>, text: string) {
  if (host.storage.read(ROTATION_FILE) !== undefined) return true
  const all = savedAccounts(host)
  if (!all.some((saved) => saved.accounts.length > 1)) return false
  writeRotation(host, fromNames(text, all))
  return true
}

export function rotationView(host: ExtensionHost): ExtensionView {
  const saved = savedAccounts(host)
  // Only engines with something to switch between; the rest are named once.
  const all = saved.filter(({ accounts }) => accounts.length > 1)
  const single = saved.filter(({ accounts }) => accounts.length === 1).map(({ engine }) => engineName(engine))
  const rotation = readRotation(host)
  const children: ExtensionView[] = [
    { type: 'heading', text: 'Accounts to rotate through' },
    {
      type: 'text',
      small: true,
      tone: 'muted',
      text: 'At a usage limit, the engine moves to the next account here that’s on and signed in, from the top. Accounts that hit their limit are skipped until it resets.',
    },
  ]
  if (!all.length) {
    children.push({ type: 'text', small: true, text: 'No engine has two saved accounts yet. Add a second account to an engine to rotate between them.' })
    children.push({ type: 'link', text: 'Add accounts in Settings → Engines', url: ACCOUNTS_LINK })
    return { type: 'stack', children }
  }
  for (const { engine, active, accounts } of all) {
    const rows = ordered(accounts, rotation[engine])
    const inRing = rows.filter(({ account, on }) => on && account.signedIn !== false).length
    children.push({ type: 'heading', text: engineName(engine) })
    rows.forEach(({ account, on }, at) => {
      const signedOut = account.signedIn === false
      children.push({
        type: 'row',
        justify: 'between',
        children: [
          {
            type: 'row',
            children: [
              { type: 'text', text: `${at + 1}. ${account.name}` },
              ...(account.id === active ? [{ type: 'badge' as const, text: 'Active', tone: 'accent' as const, hint: 'The account the engine uses now' }] : []),
              ...(signedOut ? [{ type: 'badge' as const, text: 'Signed out', tone: 'warning' as const, hint: 'Skipped until you sign it in again' }] : []),
            ],
          },
          {
            type: 'row',
            children: [
              {
                type: 'segmented',
                label: `Rotate through ${account.name}`,
                value: on ? 'on' : 'off',
                action: `use:${engine}:${account.id}`,
                options: [
                  { value: 'on', label: 'On' },
                  { value: 'off', label: 'Off' },
                ],
              },
              { type: 'button', label: 'Move up', variant: 'ghost', disabled: at === 0, hint: `Try ${account.name} earlier`, action: { name: 'move', value: { engine, id: account.id, by: -1 } } },
              { type: 'button', label: 'Move down', variant: 'ghost', disabled: at === rows.length - 1, hint: `Try ${account.name} later`, action: { name: 'move', value: { engine, id: account.id, by: 1 } } },
            ],
          },
        ],
      })
    })
    if (inRing < 2) {
      children.push({
        type: 'text',
        small: true,
        tone: 'warning',
        text: inRing ? 'Only one account is on and signed in, so there’s nothing to switch to.' : 'No account is on and signed in, so nothing switches.',
      })
    }
  }
  if (single.length) {
    const names = single.length === 1 ? single[0]! : `${single.slice(0, -1).join(', ')} and ${single.at(-1)}`
    children.push({ type: 'text', small: true, tone: 'muted', text: `${names} ${single.length === 1 ? 'has one account' : 'have one account each'}, so nothing to rotate.` })
  }
  children.push({ type: 'link', text: 'Add or sign in to accounts in Settings → Engines', url: ACCOUNTS_LINK })
  return { type: 'stack', children }
}

/** A Settings page action: an account switched on or off, or moved. */
export function rotationAction(host: ExtensionHost, action: { name: string; value?: unknown }) {
  const all = savedAccounts(host)
  const rotation = readRotation(host)
  const place = (engine: string, change: (ids: string[], off: Set<string>) => void) => {
    const saved = all.find((a) => a.engine === engine)
    if (!saved) return
    const rows = ordered(saved.accounts, rotation[engine])
    const ids = rows.map(({ account }) => account.id)
    const off = new Set(rows.filter(({ on }) => !on).map(({ account }) => account.id))
    change(ids, off)
    rotation[engine] = { order: ids, off: ids.filter((id) => off.has(id)) }
    writeRotation(host, rotation)
  }
  if (action.name.startsWith('use:')) {
    const [, engine = '', ...rest] = action.name.split(':')
    const id = rest.join(':')
    place(engine, (ids, off) => {
      if (!ids.includes(id)) return
      if (action.value === 'off') off.add(id)
      else off.delete(id)
    })
  }
  if (action.name === 'move') {
    const { engine, id, by } = (action.value ?? {}) as { engine?: string; id?: string; by?: number }
    if (typeof engine !== 'string' || typeof id !== 'string' || (by !== 1 && by !== -1)) return
    place(engine, (ids) => {
      const at = ids.indexOf(id)
      const to = at + by
      if (at < 0 || to < 0 || to >= ids.length) return
      ;[ids[at], ids[to]] = [ids[to]!, ids[at]!]
    })
  }
  host.refresh()
}
