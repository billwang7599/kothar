// Files waiting to go with the next message: picked, pasted or dropped. A file past the largest attachment in Settings
// is refused; small files are read in and ride the message as base64; bigger ones stream to the core at once
// (uploadFile), with progress on their chip. Large ones get a warning (attachmentNotes), and a huge one (possible only
// with the limit past it, or none) is attached only once the user confirms.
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
import { cutOff, forgetLocal, pendingOf, setPendingOf, subscribePending, uploading } from '../pending-attachments.ts'
import { keptUploads, type UploadKeeper } from './kept-uploads.ts'

export type AttachmentDeps = {
  upload: (file: Blob, onProgress: (fraction: number) => void) => FileUpload
  drop: (id: string) => void
  confirm: (request: { text: string; body: string; ok: string }) => Promise<boolean>
  /** Holds a chat's files while they upload, so a reload can restart them. */
  keeper?: UploadKeeper
}
const WINDOW_DEPS: AttachmentDeps = { upload: uploadFile, drop: dropUpload, confirm, keeper: keptUploads }
/** Cut-off uploads being looked up again, so two mounts don't restart one twice. */
const resuming = new Set<string>()

/** What a waiting file sends: its contents inline or its upload's id; undefined while it's still uploading. */
export function uploadOf(p: Pending): Upload | undefined {
  if (p.base64 !== undefined) return { name: p.name, mimeType: p.mimeType, base64: p.base64 }
  if (p.uploadId !== undefined) return { name: p.name, mimeType: p.mimeType, uploadId: p.uploadId, size: p.size }
  return undefined
}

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
  /** Streams a waiting file to the core, held by the keeper (for a chat) until it's there. */
  const stream = (id: string, file: Blob, name: string, preview: string | undefined) => {
    if (chatId !== undefined) deps.keeper?.keep(id, file)
    const upload = deps.upload(file, (progress) => update(id, { progress }))
    uploading.set(id, upload)
    void upload.done.then(
      ({ id: uploadId }) => {
        deps.keeper?.forget(id)
        // Removed while it streamed: the core keeps it only until it's told.
        if (!uploading.delete(id)) return deps.drop(uploadId)
        update(id, { uploadId, progress: undefined })
      },
      (error: unknown) => {
        deps.keeper?.forget(id)
        if (!uploading.delete(id)) return
        if (preview) URL.revokeObjectURL(preview)
        setPending((list) => list.filter((p) => p.id !== id))
        // The core's own refusal (its limit changed since attach) says why; anything else, just that it failed.
        notify(error instanceof UploadRefused ? `${name}: ${error.message}` : `Could not upload ${name}`)
      },
    )
  }
  useEffect(() => {
    if (chatId === undefined || !deps.keeper) return
    const keeper = deps.keeper
    for (const p of pendingOf(chatId)) {
      if (!cutOff(p) || uploading.has(p.id) || resuming.has(p.id)) continue
      resuming.add(p.id)
      void keeper.get(p.id).then((file) => {
        resuming.delete(p.id)
        if (!pendingOf(chatId).some((q) => q.id === p.id)) return
        if (!file) return setPendingOf(chatId, (list) => list.map((q) => (q.id === p.id ? { ...q, lost: true, progress: undefined } : q)))
        const preview = IMAGE_TYPES.includes(p.mimeType) ? URL.createObjectURL(file) : undefined
        setPendingOf(chatId, (list) => list.map((q) => (q.id === p.id ? { ...q, preview, progress: 0 } : q)))
        stream(p.id, file, p.name, preview)
      })
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per chat, after a reload
  }, [chatId])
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
    let inlineBytes = pendingOf(key).reduce((sum, p) => sum + (p.base64 !== undefined ? p.size : 0), 0)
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
      const inline = file.size <= INLINE_ATTACHMENT_BYTES && inlineBytes + file.size <= INLINE_ATTACHMENTS_TOTAL_BYTES
      try {
        if (inline) {
          inlineBytes += file.size
          const base64 = await readBase64(file)
          setPending((list) => [...list, { ...base, base64 }])
          continue
        }
        setPending((list) => [...list, { ...base, progress: 0 }])
        stream(id, file, name, preview)
      } catch {
        if (preview) URL.revokeObjectURL(preview)
        notify(`Could not read ${name}`)
      }
    }
  }
  // Files given back by the core (an undone message's): small ones read in, big ones already staged as uploads.
  const restore = (uploads: Upload[]) => {
    const added = uploads.map((upload): Pending => {
      if (!('base64' in upload)) return { ...upload, id: crypto.randomUUID() }
      const bytes = Uint8Array.from(atob(upload.base64), (c) => c.charCodeAt(0))
      const preview = IMAGE_TYPES.includes(upload.mimeType) && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(new Blob([bytes], { type: upload.mimeType }))
        : undefined
      return { ...upload, id: crypto.randomUUID(), size: bytes.length, preview }
    })
    if (added.length) setPending((list) => [...list, ...added])
  }
  return { pending, attach, unattach, sent, restore }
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
