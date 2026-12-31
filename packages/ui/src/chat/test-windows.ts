// For tests: a browser with windows on one origin, as held-box.ts sees them. They share localStorage, IndexedDB, a
// BroadcastChannel and Web Locks; each has a sessionStorage, which lasts over its reloads and is copied on duplicating.
import type { Upload } from '@kothar/core/shared'
import type { Kept } from './held-box.ts'

const storage = (from?: ReadonlyMap<string, string>, fits: (value: string) => boolean = () => true, wrote = () => {}) => {
  const map = new Map(from)
  return {
    map,
    get length() {
      return map.size
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (!fits(v)) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      wrote()
      map.set(k, v)
    },
    removeItem: (k: string) => void map.delete(k),
  }
}

type Listener = (event: { data: unknown }) => void
type Waiting = { page: object; grant: () => void }

/** locks: false for a page without them (plain http). room: the longest value localStorage takes. */
export function fakeWindows({ locks = true, room = Infinity }: { locks?: boolean; room?: number } = {}) {
  let writes = 0
  const local = storage(undefined, (v) => v.length <= room, () => writes++)
  const files = new Map<string, Upload[]>()
  // Every page that's open, with what it hears; a frozen one hears nothing until it wakes.
  const pages = new Map<object, { listener?: Listener; frozen?: true }>()
  const held = new Map<string, { page: object; queue: Waiting[] }>()
  const release = (page: object) => {
    pages.delete(page)
    for (const [name, lock] of held) {
      lock.queue = lock.queue.filter((w) => w.page !== page)
      if (lock.page !== page) continue
      held.delete(name)
      lock.queue.shift()?.grant()
    }
  }
  const locksOf = (page: object): Kept['locks'] => ({
    request: (name, { ifAvailable, signal }, run) =>
      new Promise((resolve, reject) => {
        const grant = () => {
          held.set(name, { page, queue: held.get(name)?.queue ?? [] })
          void Promise.resolve(run({ name })).then((value) => {
            if (held.get(name)?.page === page) held.delete(name)
            resolve(value)
          })
        }
        // As a browser does: never in the same step as the request.
        queueMicrotask(() => {
          if (!pages.has(page)) return
          const lock = held.get(name)
          if (!lock) return grant()
          if (ifAvailable) return resolve(run(null))
          const waiting = { page, grant }
          lock.queue.push(waiting)
          signal?.addEventListener('abort', () => {
            if (!lock.queue.includes(waiting)) return
            lock.queue = lock.queue.filter((w) => w !== waiting)
            reject(signal.reason)
          })
        })
      }),
  })
  const open = (from?: ReadonlyMap<string, string>) => {
    const session = storage(from)
    let page: object | undefined
    const window = {
      session,
      /** Loads the page: what its outbox is made with. The one before it is gone. */
      load(): Kept {
        window.close()
        const mine = (page = {})
        const state: { listener?: Listener; frozen?: true } = {}
        pages.set(mine, state)
        return {
          local,
          session,
          parked: { put: async (id, a) => void files.set(id, a), get: async (id) => files.get(id), drop: (id) => void files.delete(id) },
          tabs: {
            postMessage: (data) => {
              for (const [other, { listener, frozen }] of pages) if (other !== mine && !frozen) queueMicrotask(() => listener?.({ data }))
            },
            addEventListener: (_type, listener) => void (state.listener = listener),
          },
          ...(locks && { locks: locksOf(mine) }),
        }
      },
      /** The page is gone: closed, or crashed when its outbox wasn't told (leave). */
      close() {
        if (page) release(page)
        page = undefined
      },
      freeze: () => void (pages.get(page!)!.frozen = true),
      duplicate: () => open(session.map),
    }
    return window
  }
  return { open: () => open(), local, files, writes: () => writes }
}
