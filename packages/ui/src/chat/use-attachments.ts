// Files waiting to go with the next message: picked, pasted or dropped. A file past the largest attachment in Settings
// is refused; small files are read in and ride the message as base64; bigger ones stream to the core at once
// (uploadFile), with progress on their chip. Large ones get a warning (attachmentNotes), and a huge one (possible only
// with the limit past it, or none) is attached only once the user confirms.
// A failed upload keeps its chip, marked, with Try again (retry) while the file is still at hand: held in this window,
// or kept (for a chat) in the keeper across a reload. So is a small one too big for localStorage, which is read in again. A file the core refused for its size can't go as it is, so it
// gets no Try again and is let go at once.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type DragEvent } from 'react'
import {
  HUGE_ATTACHMENT_BYTES,
  IMAGE_TYPES,
  INLINE_ATTACHMENT_BYTES,
  INLINE_ATTACHMENTS_TOTAL_BYTES,
  LARGE_ATTACHMENT_BYTES,
  LARGE_ATTACHMENTS_TOTAL_BYTES,
  tooBigReason,
  type Upload,
} from '@kothar/core/shared'
import { dropUpload, uploadFile, UploadRefused, type FileUpload } from '../connection.ts'
import { confirm } from '../controls.tsx'
import { formatBytes } from '../format.ts'
import type { Pending } from './attachments.tsx'
import { bytesOf, cutOff, forgetLocal, pendingOf, setPendingOf, subscribePending, uploading } from '../pending-attachments.ts'
import { keptUploads, type UploadKeeper } from './kept-uploads.ts'

export type AttachmentDeps = {
  upload: (file: Blob, onProgress: (fraction: number) => void) => FileUpload
  drop: (id: string) => void
  confirm: (request: { text: string; body: string; ok: string }) => Promise<boolean>
  /** Holds a chat's files while they upload, so a reload can restart them. */
  keeper?: UploadKeeper
}
const WINDOW_DEPS: AttachmentDeps = { upload: uploadFile, drop: dropUpload, confirm, keeper: keptUploads }
/** Cut-off or failed uploads being looked up again, so two mounts (or two clicks) don't restart one twice. */
const resuming = new Set<string>()
/** The files of uploads started in this window, by their file's id, until they're uploaded or let go: Try again's. */
const held = new Map<string, Blob>()

/** What a waiting file sends: its contents inline or its upload's id; undefined while it's still uploading. */
export function uploadOf(p: Pending): Upload | undefined {
  if (p.base64 !== undefined) return { name: p.name, mimeType: p.mimeType, base64: p.base64 }
  if (p.uploadId !== undefined) return { name: p.name, mimeType: p.mimeType, uploadId: p.uploadId, size: p.size }
  return undefined
}

/** Files given back (an undone or taken back message's), as waiting ones: small ones read in, big ones staged uploads. */
export const pendingFrom = (uploads: readonly Upload[]) =>
  uploads.map((upload): Pending => {
    if (!('base64' in upload)) return { ...upload, id: crypto.randomUUID() }
    const bytes = bytesOf(upload.base64)
    const file = new Blob([bytes], { type: upload.mimeType })
    const preview = IMAGE_TYPES.includes(upload.mimeType) && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : undefined
    return { ...upload, id: crypto.randomUUID(), size: bytes.length, preview, file }
  })

/** Whether a file of this size can ride the message itself, beside the waiting ones that do. */
const fitsInline = (size: number, waiting: readonly Pending[]) =>
  size <= INLINE_ATTACHMENT_BYTES && size + waiting.reduce((sum, p) => sum + (p.base64 !== undefined ? p.size : 0), 0) <= INLINE_ATTACHMENTS_TOTAL_BYTES

/** Whether a waiting file is big enough to warn about. */
export const isLarge = (p: Pick<Pending, 'size'>) => p.size > LARGE_ATTACHMENT_BYTES

/** The size of the waiting files together, and the warnings to show by them (inline, amber). */
export function attachmentNotes(pending: Pick<Pending, 'name' | 'mimeType' | 'size'>[]) {
  const total = pending.reduce((sum, p) => sum + p.size, 0)
  const warnings: string[] = []
  for (const p of pending) {
    if (!isLarge(p)) continue
    warnings.push(
      IMAGE_TYPES.includes(p.mimeType)
        ? `Large: ${p.name} is ${formatBytes(p.size)}, too big to show the agent as a picture. It gets the file's path.`
        : `Large: ${p.name} is ${formatBytes(p.size)}. An agent that reads it may use a lot of context.`,
    )
  }
  if (pending.length > 1 && total > LARGE_ATTACHMENTS_TOTAL_BYTES) {
    warnings.push(`Large: ${formatBytes(total)} in all. Slow to send, and costly in context if agents read it all.`)
  }
  return { total, warnings }
}

const readBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

/** Lets go of files no message will take: their previews, their uploads streaming, and (drop) what they staged. */
export function letGo(removed: Pending[], drop: boolean, deps: Pick<AttachmentDeps, 'drop' | 'keeper'> = WINDOW_DEPS) {
  for (const p of removed) {
    deps.keeper?.forget(p.id)
    held.delete(p.id)
    if (p.preview) URL.revokeObjectURL(p.preview)
    uploading.get(p.id)?.abort()
    uploading.delete(p.id)
    if (drop && p.uploadId) deps.drop(p.uploadId)
  }
}

/** The files waiting to go with chatId's next message, kept per chat; without a chatId, only while mounted. */
export function useAttachments(
  notify: (message: string) => void,
  limit: number | undefined,
  deps: AttachmentDeps = WINDOW_DEPS,
  chatId?: string,
) {
  const local = `local:${useId()}`
  const key = chatId ?? local
  const pending = useSyncExternalStore(subscribePending, () => pendingOf(key))
  const setPending = (change: (list: Pending[]) => Pending[]) => setPendingOf(key, change)
  const depsRef = useRef(deps)
  // oxlint-disable-next-line react/refs -- the latest deps, for the unmount cleanup
  depsRef.current = deps
  const forget = (removed: Pending[], drop: boolean) => letGo(removed, drop, depsRef.current)
  useEffect(
    () => () => {
      if (chatId !== undefined) return
      forget(pendingOf(local), true)
      forgetLocal(local)
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, on unmount
    [],
  )

  const update = (id: string, change: Partial<Pending>) =>
    setPending((list) => list.map((p) => (p.id === id ? { ...p, ...change } : p)))
  /**
   * Streams a waiting file to the core, held (and for a chat, kept by the keeper: keep, unless it already is) until
   * it's there. A failure leaves the chip, marked; one the core refused for its size lets the file go.
   */
  const stream = (id: string, file: Blob, keep = true) => {
    held.set(id, file)
    if (keep && chatId !== undefined) deps.keeper?.keep(id, file)
    const upload = deps.upload(file, (progress) => update(id, { progress }))
    uploading.set(id, upload)
    void upload.done.then(
      ({ id: uploadId }) => {
        // Removed while it streamed: the core keeps it only until it's told (and letGo let go of the file).
        if (!uploading.delete(id)) return deps.drop(uploadId)
        held.delete(id)
        deps.keeper?.forget(id)
        update(id, { uploadId, progress: undefined })
      },
      (error: unknown) => {
        if (!uploading.delete(id)) return
        // The core's own refusal (its limit changed since attach) says why, and the same file would be refused again.
        const refused = error instanceof UploadRefused
        if (refused) {
          held.delete(id)
          deps.keeper?.forget(id)
        }
        update(id, { progress: undefined, failed: { ...(refused && { reason: error.message }), retry: !refused } })
      },
    )
  }
  /** Shows a found file's upload starting again on its chip, with a fresh preview if the reload took the old one. */
  const restart = (id: string, file: Blob) => {
    const p = pendingOf(key).find((q) => q.id === id)
    if (!p) return
    const preview = p.preview ?? (IMAGE_TYPES.includes(p.mimeType) ? URL.createObjectURL(file) : undefined)
    update(id, { preview, progress: 0, failed: undefined, lost: undefined })
    stream(id, file, false)
  }
  /**
   * Looks for a file the window no longer holds (a reload let go of it) in the keeper: a small one is read in, a big one
   * uploads again. Missing, its chip is lost.
   */
  const find = (id: string, keeper: UploadKeeper) => {
    resuming.add(id)
    void keeper.get(id).then(async (file) => {
      const base64 = file && file.size <= INLINE_ATTACHMENT_BYTES ? await readBase64(file).catch(() => undefined) : undefined
      resuming.delete(id)
      const p = pendingOf(key).find((q) => q.id === id)
      // Gone, or filled again meanwhile (refillPending).
      if (!p || p.base64 !== undefined || p.uploadId !== undefined) return
      if (!file) return update(id, { lost: true, failed: undefined, progress: undefined })
      if (base64 === undefined || !fitsInline(file.size, pendingOf(key))) return restart(id, file)
      const preview = p.preview ?? (IMAGE_TYPES.includes(p.mimeType) ? URL.createObjectURL(file) : undefined)
      update(id, { base64, file, preview, progress: undefined, failed: undefined, lost: undefined })
    })
  }
  useEffect(() => {
    if (chatId === undefined || !deps.keeper) return
    for (const p of pendingOf(chatId)) {
      if (!cutOff(p) || uploading.has(p.id) || resuming.has(p.id)) continue
      find(p.id, deps.keeper)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- after a reload, and when a set-aside draft brings its files
  }, [chatId, pending])
  /** Try again: the same file uploads again in the same chip. Once only, however many clicks; × stops it. */
  const retry = (file: Pending) => {
    const p = pendingOf(key).find((q) => q.id === file.id)
    if (!p?.failed?.retry || uploading.has(p.id) || resuming.has(p.id)) return
    const kept = held.get(p.id)
    if (kept) return restart(p.id, kept)
    const keeper = chatId === undefined ? undefined : deps.keeper
    if (!keeper) return update(p.id, { lost: true, failed: undefined })
    update(p.id, { failed: undefined, progress: 0 })
    find(p.id, keeper)
  }
  const unattach = (removed: Pending[]) => {
    forget(removed, true)
    const ids = new Set(removed.map((p) => p.id))
    setPending((list) => list.filter((p) => !ids.has(p.id)))
  }
  const sent = (taken: Pending[]) => {
    forget(taken, false)
    const ids = new Set(taken.map((p) => p.id))
    setPending((list) => list.filter((p) => !ids.has(p.id)))
  }
  const attach = async (files: File[]) => {
    for (const file of files) {
      const name = file.name || 'attachment'
      const tooBig = tooBigReason(name, file.size, limit)
      if (tooBig) {
        notify(tooBig)
        continue
      }
      if (file.size > HUGE_ATTACHMENT_BYTES) {
        const ok = await deps.confirm({
          text: `Attach ${name}? It's ${formatBytes(file.size)}.`,
          body: 'Very large files take a while to upload and fill disk space in the chat folder. An agent that reads it may use a lot of context.',
          ok: 'Attach',
        })
        if (!ok) continue
      }
      const mimeType = file.type || 'application/octet-stream'
      const preview = IMAGE_TYPES.includes(mimeType) ? URL.createObjectURL(file) : undefined
      const id = crypto.randomUUID()
      const base = { id, name, mimeType, size: file.size, preview }
      try {
        if (fitsInline(file.size, pendingOf(key))) {
          const base64 = await readBase64(file)
          setPending((list) => [...list, { ...base, file, base64 }])
          continue
        }
        setPending((list) => [...list, { ...base, progress: 0 }])
        stream(id, file)
      } catch {
        if (preview) URL.revokeObjectURL(preview)
        notify(`Could not read ${name}`)
      }
    }
  }
  return { pending, attach, unattach, sent, retry }
}

/**
 * Dropping files anywhere on the chat attaches them while canAttach. dragging is true while files are held over it;
 * dropHandlers go on the element that takes the drop.
 */
export function useFileDrop(canAttach: boolean, attach: (files: File[]) => Promise<void>) {
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')
  const dropHandlers = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      dragDepth.current++
      setDragging(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (!carriesFiles(e) || --dragDepth.current > 0) return
      setDragging(false)
    },
    onDragOver: (e: DragEvent) => carriesFiles(e) && e.preventDefault(),
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      if (canAttach) void attach([...e.dataTransfer.files])
    },
  }
  return { dragging, dropHandlers }
}
