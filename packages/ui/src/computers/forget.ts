// Forgetting what this Mac kept for a server that was removed (computers/removing.ts). Apart from computer-key.ts, which
// every window loads at launch, since only removing a computer needs it.
import { computerKey } from '../computer-key.ts'

type Keyed = { readonly length: number; key(index: number): string | null; removeItem(key: string): void }

/**
 * Forgets everything kept on this Mac for a removed server: its keys in localStorage and this window's sessionStorage,
 * its IndexedDB databases. Only that server's: This Mac's and the other servers' stay.
 */
export function forgetComputer(id: string, stores: Keyed[] = browserStores(), databases = browserDatabases()) {
  if (!id) return
  const mine = computerKey('', id)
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
