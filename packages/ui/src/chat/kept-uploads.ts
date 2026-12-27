import { computerKey } from '../computer-key.ts'

/**
 * Files a reload would lose: ones still uploading, so their uploads can start again, and unsent ones too big for
 * localStorage (pending-attachments.ts). Held until they're uploaded, sent or removed.
 */
export type UploadKeeper = {
  /** Whether it's kept: false with no room, or no IndexedDB. */
  keep: (id: string, file: Blob) => Promise<boolean>
  forget: (id: string) => void
  get: (id: string) => Promise<Blob | undefined>
}

/** A store of the window's own in IndexedDB, which holds far more than the other storage and takes a File as it is. */
export function fileStore<T>(name: string, store: string) {
  let opening: Promise<IDBDatabase> | undefined
  const run = async <R>(mode: IDBTransactionMode, make: (store: IDBObjectStore) => IDBRequest<R>) => {
    const db = await (opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(computerKey(name), 1)
      request.onupgradeneeded = () => request.result.createObjectStore(store)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    }))
    return new Promise<R>((resolve, reject) => {
      const transaction = db.transaction(store, mode)
      const request = make(transaction.objectStore(store))
      // Done only once it's all written: running out of room can show as late as that, and a reload right after finds it.
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error ?? request.error)
    })
  }
  return {
    put: async (id: string, value: T) => void (await run('readwrite', (s) => s.put(value, id))),
    get: (id: string) => run<T | undefined>('readonly', (s) => s.get(id)),
    drop: (id: string) => void run('readwrite', (s) => s.delete(id)).catch(() => {}),
  }
}

const files = fileStore<Blob>('kothar-uploads', 'files')

/** The window's keeper; nothing is kept where IndexedDB is missing. */
export const keptUploads: UploadKeeper = {
  keep: (id, file) => files.put(id, file).then(() => true, () => false),
  forget: files.drop,
  get: (id) => files.get(id).catch(() => undefined),
}
