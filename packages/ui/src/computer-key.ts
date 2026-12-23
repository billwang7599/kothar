// Which computer a stored thing belongs to. Switching computers reloads the same page, so localStorage,
// sessionStorage, IndexedDB and BroadcastChannel are shared by This Mac and every server, and Home is `main` on all of
// them. Anything about a chat, a space, a path or a file on a computer is kept under that computer's key; what's about
// this window and its look (theme, fonts, widths, shortcuts, notifications) stays shared.
//
// This Mac's keys keep their exact names, so nothing moves and nothing changes until a server is added. A server's get
// its id in front. The id comes from the window's `?computer=`, the same source as onServer() (connection.ts), and a
// page never changes it without a reload, so a module may work its keys out once as it loads.

const PREFIX = 'kothar@'

/** The id of the server this window shows, or '' for This Mac. */
export function shownComputer(search = typeof location === 'undefined' ? '' : location.search) {
  return new URLSearchParams(search).get('computer') ?? ''
}

/** A storage key (or IndexedDB or channel name) for the computer shown: This Mac's as it is, a server's with its id. */
export function computerKey(key: string, computer = shownComputer()) {
  return computer ? `${PREFIX}${computer}:${key}` : key
}

type Keyed = { readonly length: number; key(index: number): string | null; removeItem(key: string): void }

/**
 * Forgets everything kept on this Mac for a removed server: its keys in localStorage and this window's sessionStorage,
 * its IndexedDB databases. Only that server's: This Mac's and the other servers' stay.
 */
export function forgetComputer(id: string, stores: Keyed[] = browserStores(), databases = browserDatabases()) {
  if (!id) return
  const mine = `${PREFIX}${id}:`
  for (const store of stores) {
    const keys: string[] = []
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i)
      if (key?.startsWith(mine)) keys.push(key)
    }
    for (const key of keys) store.removeItem(key)
  }
  for (const name of SCOPED_DATABASES) databases?.(computerKey(name, id))
}

/** IndexedDB databases kept per computer (chat/outbox.ts, chat/kept-uploads.ts). */
export const SCOPED_DATABASES = ['kothar-outbox', 'kothar-uploads'] as const

function browserStores(): Keyed[] {
  const stores: Keyed[] = []
  try {
    if (typeof localStorage !== 'undefined') stores.push(localStorage)
    if (typeof sessionStorage !== 'undefined') stores.push(sessionStorage)
  } catch {}
  return stores
}

function browserDatabases() {
  if (typeof indexedDB === 'undefined') return undefined
  return (name: string) => {
    try {
      indexedDB.deleteDatabase(name)
    } catch {}
  }
}
