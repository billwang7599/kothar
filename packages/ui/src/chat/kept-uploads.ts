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

/** Puts a file in the store. Done only once it's all written, since running out of room can show as late as that. */
async function put(id: string, file: Blob) {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const writing = db.transaction(STORE, 'readwrite')
    writing.oncomplete = () => resolve()
    writing.onabort = () => reject(writing.error)
    writing.objectStore(STORE).put(file, id)
  })
}

/** The window's keeper, in IndexedDB, which stores a File as it is; nothing is kept where IndexedDB is missing. */
export const keptUploads: UploadKeeper =
  typeof indexedDB === 'undefined'
    ? { keep: async () => false, forget: () => {}, get: async () => undefined }
    : {
        keep: (id, file) => put(id, file).then(() => true, () => false),
        forget: (id) => void run('readwrite', (s) => s.delete(id)).catch(() => {}),
        get: (id) => run<Blob | undefined>('readonly', (s) => s.get(id) as IDBRequest<Blob | undefined>).catch(() => undefined),
      }
