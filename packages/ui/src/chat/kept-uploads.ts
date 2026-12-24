import { computerKey } from '../computer-key.ts'

/** Files still uploading, held until the core has them, so a reload can start their uploads again. */
export type UploadKeeper = {
  keep: (id: string, file: Blob) => void
  forget: (id: string) => void
  get: (id: string) => Promise<Blob | undefined>
}

const STORE = 'files'
let opening: Promise<IDBDatabase> | undefined

/** One connection for the window; requests made in order run in order. */
function database() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(computerKey('kothar-uploads'), 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return opening
}

/** Runs one request on the store; any failure reads as nothing kept. */
async function run<T>(mode: IDBTransactionMode, make: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const request = make(db.transaction(STORE, mode).objectStore(STORE))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** The window's keeper, in IndexedDB, which stores a File as it is; nothing is kept where IndexedDB is missing. */
export const keptUploads: UploadKeeper =
  typeof indexedDB === 'undefined'
    ? { keep: () => {}, forget: () => {}, get: async () => undefined }
    : {
        keep: (id, file) => void run('readwrite', (s) => s.put(file, id)).catch(() => {}),
        forget: (id) => void run('readwrite', (s) => s.delete(id)).catch(() => {}),
        get: (id) => run<Blob | undefined>('readonly', (s) => s.get(id) as IDBRequest<Blob | undefined>).catch(() => undefined),
      }
