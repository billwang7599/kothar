import { IMAGE_TYPES } from '@kothar/core/shared'
import type { Pending } from './chat/attachments.tsx'
import { keptUploads } from './chat/kept-uploads.ts'
import type { FileUpload } from './connection.ts'
import { computerKey } from './computer-key.ts'
import { showToast } from './controls.tsx'

const KEY = computerKey('kothar.pendingAttachments')
/** The most file contents kept in localStorage, all chats' together, in bytes of base64. Bigger ones go to the keeper. */
const STORED_BYTES = 2_000_000

const lists = new Map<string, Pending[]>()
const listeners = new Set<() => void>()
/** Uploads still streaming, by their file's id, so removing the file (from any mount) stops its upload. */
export const uploading = new Map<string, FileUpload>()

type Stored = Omit<Pending, 'preview' | 'progress' | 'file'>

function readAll(): Record<string, Stored[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return saved && typeof saved === 'object' ? (saved as Record<string, Stored[]>) : {}
  } catch {
    return {}
  }
}

/** A file's bytes from base64. A plain loop: Uint8Array.from with a callback froze the window for a second on 30 MB. */
export function bytesOf(base64: string) {
  const text = atob(base64)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

function blobOf(p: Stored) {
  if (p.base64 === undefined) return undefined
  try {
    return new Blob([bytesOf(p.base64)], { type: p.mimeType })
  } catch {
    return undefined
  }
}

function previewOf(p: Stored) {
  if (!IMAGE_TYPES.includes(p.mimeType) || typeof URL.createObjectURL !== 'function') return undefined
  const file = blobOf(p)
  return file && URL.createObjectURL(file)
}

/**
 * A file a reload left without its contents (its upload cut off, or too big for localStorage), until it's found again
 * (use-attachments.ts) or found missing. One whose upload failed isn't: it waits, kept, for Try again or ×.
 */
export const cutOff = (p: Omit<Pending, 'preview'>) => p.base64 === undefined && p.uploadId === undefined && !p.lost && !p.failed

function load(chatId: string): Pending[] {
  const stored = readAll()[chatId]
  if (!Array.isArray(stored)) return []
  const files = stored.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
  for (const p of files) if (cutOff(p)) inKeeper.add(p.id)
  return files.map((p) => ({ ...p, preview: previewOf(p), ...(cutOff(p) && { progress: 0 }) }))
}

function save(all: Record<string, Stored[]>) {
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all))
    else localStorage.removeItem(KEY)
    return true
  } catch {
    return false
  }
}

// Files the user was told a reload would lose, so each is told of once.
const told = new Set<string>()
function sayNotSaved(files: readonly Pending[]) {
  const news = files.filter((p) => !told.has(p.id))
  if (!news.length) return
  for (const p of news) told.add(p.id)
  const them = news.length > 1 ? 'them' : 'it'
  showToast({ message: `Couldn’t save ${news.map((p) => p.name).join(', ')}`, detail: `This window has no room left to save ${them}. Send ${them} before you close or reload.` })
}

// Files whose contents the keeper has, or was asked to keep.
const inKeeper = new Set<string>()
const keeping = new Set<Promise<void>>()
/** Resolves once every file given to the keeper so far is in it, or couldn't be and the user was told. */
export const contentsKept = () => Promise.all(keeping)
function keepContents(p: Pending) {
  if (inKeeper.has(p.id)) return
  inKeeper.add(p.id)
  const file = p.file ?? blobOf(p)
  const done = (file ? keptUploads.keep(p.id, file) : Promise.resolve(false)).then((kept) => {
    keeping.delete(done)
    // Not if it was sent or removed meanwhile.
    if (!kept && [...lists.values()].some((list) => list.some((q) => q.id === p.id))) sayNotSaved([p])
  })
  keeping.add(done)
}

/**
 * Saves the chat's waiting files. Small contents go beside their names while there's room, so they're there at once
 * after a reload; the rest go to the keeper, and are found again like a cut-off upload (use-attachments.ts).
 */
function store(chatId: string, list: Pending[]) {
  const all = readAll()
  delete all[chatId]
  const others = Object.values(all).flat().reduce((sum, p) => sum + (p?.base64?.length ?? 0), 0)
  // Whether the names were saved, with up to `room` of contents; the contents left out go to the keeper.
  const saveWith = (room: number) => {
    const left: Pending[] = []
    const kept = list.map((p): Stored => {
      const { preview: _, progress: __, file: ___, base64, ...named } = p
      if (base64 === undefined) return named
      if (base64.length <= room) {
        room -= base64.length
        return { ...named, base64 }
      }
      left.push(p)
      return named
    })
    if (!save(kept.length ? { ...all, [chatId]: kept } : all)) return false
    left.forEach(keepContents)
    return true
  }
  // Drafts share the same storage, so it can be full before the contents reach their own limit.
  if (!saveWith(STORED_BYTES - others) && !saveWith(0)) sayNotSaved(list)
}

/** The chat's waiting files. The same array until they change, for useSyncExternalStore. */
export function pendingOf(key: string): Pending[] {
  let list = lists.get(key)
  if (!list) {
    list = key.startsWith('local:') ? [] : load(key)
    lists.set(key, list)
  }
  return list
}

/** Changes the chat's waiting files; a "local:" key (a composer with no chat) isn't stored. */
export function setPendingOf(key: string, change: (list: Pending[]) => Pending[]) {
  const before = pendingOf(key)
  const next = change(before)
  if (next === before) return
  lists.set(key, next)
  if (!key.startsWith('local:')) store(key, next)
  for (const listener of listeners) listener()
}

/** Gives waiting files a reload left without their contents those contents again, by the file's id, wherever they wait. */
export function refillPending(files: ReadonlyMap<string, Pending>) {
  const empty = (p: Pending) => files.has(p.id) && p.base64 === undefined && p.uploadId === undefined
  for (const key of new Set([...lists.keys(), ...Object.keys(readAll())])) {
    if (!pendingOf(key).some(empty)) continue
    setPendingOf(key, (list) =>
      list.map((p) => {
        if (!empty(p)) return p
        inKeeper.delete(p.id)
        return { ...files.get(p.id)!, id: p.id }
      }),
    )
  }
}

export function subscribePending(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Lets go of a composer's own files (no chat), when it unmounts. */
export function forgetLocal(key: string) {
  lists.delete(key)
}

/** Where a set-aside draft's files wait (drafts.ts stashDraft): a key of their own, gone with the chat. */
export const stashKey = (chatId: string) => `stash:${chatId}:${crypto.randomUUID()}`
const ownerOf = (key: string) => (key.startsWith('stash:') ? key.split(':')[1]! : key)

/** Lets go of a set-aside draft's files along with it. What they staged is swept later (core uploads.ts). */
export function dropStashed(key: string) {
  for (const p of pendingOf(key)) keptUploads.forget(p.id)
  setPendingOf(key, () => [])
}

/** Drops the waiting files of chats that no longer exist and returns them, to be let go. away: as pruneDrafts'. */
export function prunePending(chatIds: Iterable<string>, away = (_id: string) => false): Pending[] {
  const kept = new Set(chatIds)
  const stored = readAll()
  const gone = new Set([...lists.keys(), ...Object.keys(stored)].filter((id) => !id.startsWith('local:') && !kept.has(ownerOf(id)) && !away(ownerOf(id))))
  const removed: Pending[] = []
  for (const id of gone) {
    removed.push(...pendingOf(id))
    setPendingOf(id, () => [])
    lists.delete(id)
  }
  return removed
}
