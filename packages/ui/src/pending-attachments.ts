import { IMAGE_TYPES } from '@kothar/core/shared'
import type { Pending } from './chat/attachments.tsx'
import type { FileUpload } from './connection.ts'
import { computerKey } from './computer-key.ts'

const KEY = computerKey('kothar.pendingAttachments')
/** The most file contents kept in localStorage across a reload, in bytes of base64. */
const STORED_BYTES = 2_000_000

const lists = new Map<string, Pending[]>()
const listeners = new Set<() => void>()
/** Uploads still streaming, by their file's id, so removing the file (from any mount) stops its upload. */
export const uploading = new Map<string, FileUpload>()

type Stored = Omit<Pending, 'preview' | 'progress'>

function readAll(): Record<string, Stored[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return saved && typeof saved === 'object' ? (saved as Record<string, Stored[]>) : {}
  } catch {
    return {}
  }
}

function previewOf(p: Stored) {
  if (p.base64 === undefined || !IMAGE_TYPES.includes(p.mimeType) || typeof URL.createObjectURL !== 'function') return undefined
  try {
    const bytes = Uint8Array.from(atob(p.base64), (c) => c.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes], { type: p.mimeType }))
  } catch {
    return undefined
  }
}

/**
 * A file whose upload a reload cut off, until its file is found again (use-attachments.ts) or found missing. One whose
 * upload failed isn't: it waits, kept, for Try again or ×.
 */
export const cutOff = (p: Omit<Pending, 'preview'>) => p.base64 === undefined && p.uploadId === undefined && !p.lost && !p.failed

function load(chatId: string): Pending[] {
  const stored = readAll()[chatId]
  if (!Array.isArray(stored)) return []
  return stored
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
    .map((p) => ({ ...p, preview: previewOf(p), ...(cutOff(p) && { progress: 0 }) }))
}

function store(chatId: string, list: Pending[]) {
  const all = readAll()
  let budget = STORED_BYTES
  const kept: Stored[] = []
  for (const { preview: _, progress: __, ...p } of list) {
    if (p.base64 === undefined) kept.push(p)
    else if (p.base64 !== undefined && p.base64.length <= budget) {
      budget -= p.base64.length
      kept.push(p)
    }
  }
  if (kept.length) all[chatId] = kept
  else delete all[chatId]
  try {
    if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all))
    else localStorage.removeItem(KEY)
  } catch {
    // Storage full: they're still kept until a reload.
  }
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

/** Drops the waiting files of chats that no longer exist and returns them, to be let go. */
export function prunePending(chatIds: Iterable<string>): Pending[] {
  const kept = new Set(chatIds)
  const stored = readAll()
  const gone = new Set([...lists.keys(), ...Object.keys(stored)].filter((id) => !id.startsWith('local:') && !kept.has(ownerOf(id))))
  const removed: Pending[] = []
  for (const id of gone) {
    removed.push(...pendingOf(id))
    setPendingOf(id, () => [])
    lists.delete(id)
  }
  return removed
}
