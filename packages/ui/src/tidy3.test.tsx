// @vitest-environment jsdom
import { Tooltip } from 'radix-ui'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { INLINE_ATTACHMENT_BYTES } from '@kothar/core/shared'
import type { FileUpload } from './connection.ts'
import { lostText } from './chat/composer.tsx'
import type { UploadKeeper } from './chat/kept-uploads.ts'
import type { AttachmentDeps } from './chat/use-attachments.ts'
import chatSource from './chat.tsx?raw'
import { PanelToggle } from './controls.tsx'
import { reloadPanelWidths, ResizeHandle, type Panel } from './panel-width.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement

beforeEach(() => {
  localStorage.clear()
  reloadPanelWidths()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
})

const handle = (panel: Panel) => {
  act(() => root.render(<ResizeHandle panel={panel} />))
  return container.querySelector<HTMLElement>('[role="separator"]')!.className.split(' ')
}

test('the sidebar handles take 24 px, reaching 20 px into the side with no scrollbar', () => {
  expect(handle('sidebar')).toEqual(expect.arrayContaining(['w-24', '-right-20']))
  expect(handle('context')).toEqual(expect.arrayContaining(['w-24', '-left-4']))
})

test('the handle keeps a thin line and its focus ring', () => {
  const classes = handle('sidebar')
  expect(classes).toEqual(
    expect.arrayContaining(['before:w-5', 'hover:before:bg-accent/40', 'focus-visible:outline-2']),
  )
  expect(classes).not.toContain('hover:bg-accent/40')
})

test('a panel toggle sits above a resize handle beside it', () => {
  act(() =>
    root.render(
      <Tooltip.Provider>
        <PanelToggle side="left" label="Left sidebar" noun="left sidebar" open toggle={() => {}} />
      </Tooltip.Provider>,
    ),
  )
  expect(container.querySelector('button[aria-label="Left sidebar"]')!.className).toContain('z-20')
})

test('no Chat width slider sits in the chat: its width is a slider in Settings → Appearance', () => {
  expect(chatSource).not.toContain('aria-label="Chat width"')
  expect(chatSource).not.toContain('type="range"')
})

describe('a file still uploading when the window reloads', () => {
  const memoryKeeper = () => {
    const files = new Map<string, Blob>()
    const keeper: UploadKeeper = {
      keep: async (id, file) => !!files.set(id, file),
      forget: (id) => void files.delete(id),
      get: async (id) => files.get(id),
    }
    return { keeper, files }
  }
  const fakeUploads = (keeper: UploadKeeper) => {
    const started: { file: Blob; finish: (id: string) => void }[] = []
    const deps: AttachmentDeps = {
      upload: (file) => {
        let finish!: (id: string) => void
        const done = new Promise<{ id: string; size: number }>(
          (resolve) => (finish = (id) => resolve({ id, size: file.size })),
        )
        started.push({ file, finish })
        return { done, abort: () => {} } as unknown as FileUpload
      },
      drop: () => {},
      confirm: async () => true,
      keeper,
    }
    return { deps, started }
  }
  // A fresh copy of the attachment modules, as after a reload; localStorage carries over.
  const reload = async () => {
    vi.resetModules()
    return import('./chat/use-attachments.ts')
  }
  async function mountIn(chatId: string, deps: AttachmentDeps) {
    const { useAttachments } = await reload()
    const hook: { current?: ReturnType<typeof useAttachments> } = {}
    function Probe() {
      hook.current = useAttachments(() => {}, undefined, deps, chatId)
      return null
    }
    act(() => root.render(<Probe key={Math.random()} />))
    await act(async () => {})
    return hook as { current: ReturnType<typeof useAttachments> }
  }
  const big = () => new File([new Uint8Array(INLINE_ATTACHMENT_BYTES + 1)], 'clip.mov', { type: 'video/quicktime' })

  test('starts uploading again, and is let go of once the core has it', async () => {
    const { keeper, files } = memoryKeeper()
    const before = fakeUploads(keeper)
    let hook = await mountIn('c1', before.deps)
    await act(() => hook.current.attach([big()]))
    expect(files.size).toBe(1)

    const after = fakeUploads(keeper)
    hook = await mountIn('c1', after.deps)
    expect(after.started).toHaveLength(1)
    expect((after.started[0]!.file as File).name).toBe('clip.mov')
    expect(hook.current.pending).toMatchObject([{ name: 'clip.mov', progress: 0 }])
    await act(async () => after.started[0]!.finish('u1'))
    expect(hook.current.pending).toMatchObject([{ name: 'clip.mov', uploadId: 'u1' }])
    expect(hook.current.pending[0]!.progress).toBeUndefined()
    expect(files.size).toBe(0)
  })

  test("says to attach it again when its file can't be found, and Remove lets it go", async () => {
    const { keeper, files } = memoryKeeper()
    let hook = await mountIn('c2', fakeUploads(keeper).deps)
    await act(() => hook.current.attach([big()]))
    files.clear()
    const after = fakeUploads(keeper)
    hook = await mountIn('c2', after.deps)
    expect(after.started).toHaveLength(0)
    expect(hook.current.pending).toMatchObject([{ name: 'clip.mov', lost: true }])
    expect(lostText('clip.mov')).toBe("clip.mov didn't finish uploading before the reload. Attach it again.")
    act(() => hook.current.unattach(hook.current.pending))
    expect(hook.current.pending).toEqual([])
    expect(localStorage.getItem('kothar.pendingAttachments')).toBeNull()
  })

  // A keeper's fake upload that fails at once, then (after) works.
  const failingUploads = (keeper: UploadKeeper) => {
    const fake = fakeUploads(keeper)
    let fails = true
    const deps: AttachmentDeps = {
      ...fake.deps,
      upload: (file, progress) => {
        const upload = fake.deps.upload(file, progress)
        return fails ? { ...upload, done: Promise.reject(new Error('Upload failed (500)')) } : upload
      },
    }
    return { deps, started: fake.started, works: () => void (fails = false) }
  }

  test('a failed upload keeps its file until it uploads on Try again, and lets it go then', async () => {
    const { keeper, files } = memoryKeeper()
    const fake = failingUploads(keeper)
    const hook = await mountIn('c4', fake.deps)
    await act(() => hook.current.attach([big()]))
    await act(async () => {})
    expect(hook.current.pending).toMatchObject([{ name: 'clip.mov', failed: { retry: true } }])
    expect(files.size).toBe(1)
    fake.works()
    await act(async () => hook.current.retry(hook.current.pending[0]!))
    await act(async () => fake.started[1]!.finish('u4'))
    expect(hook.current.pending).toMatchObject([{ name: 'clip.mov', uploadId: 'u4' }])
    expect(files.size).toBe(0)
  })

  test('a failed upload stays failed across a reload, never stuck at 0%, and Try again finds its kept file', async () => {
    const { keeper, files } = memoryKeeper()
    let hook = await mountIn('c5', failingUploads(keeper).deps)
    await act(() => hook.current.attach([big()]))
    await act(async () => {})
    const after = fakeUploads(keeper)
    hook = await mountIn('c5', after.deps)
    expect(after.started).toHaveLength(0)
    expect(hook.current.pending).toMatchObject([{ name: 'clip.mov', failed: { retry: true } }])
    expect(hook.current.pending[0]!.progress).toBeUndefined()
    await act(async () => hook.current.retry(hook.current.pending[0]!))
    expect(after.started).toHaveLength(1)
    expect((after.started[0]!.file as File).name).toBe('clip.mov')
    await act(async () => after.started[0]!.finish('u5'))
    expect(hook.current.pending).toMatchObject([{ uploadId: 'u5' }])
    expect(files.size).toBe(0)
  })

  test('a failed file is let go when it is removed or its chat is deleted', async () => {
    const { keeper, files } = memoryKeeper()
    const hook = await mountIn('c6', failingUploads(keeper).deps)
    await act(() => hook.current.attach([big()]))
    await act(async () => {})
    expect(files.size).toBe(1)
    act(() => hook.current.unattach(hook.current.pending))
    expect(files.size).toBe(0)

    const other = await mountIn('c7', failingUploads(keeper).deps)
    await act(() => other.current.attach([big()]))
    await act(async () => {})
    expect(files.size).toBe(1)
    const { prunePending } = await import('./pending-attachments.ts')
    const { letGo } = await import('./chat/use-attachments.ts')
    act(() => letGo(prunePending([]), true, { drop: () => {}, keeper }))
    expect(files.size).toBe(0)
  })

  test('removing it while it uploads drops its kept file', async () => {
    const { keeper, files } = memoryKeeper()
    const hook = await mountIn('c3', fakeUploads(keeper).deps)
    await act(() => hook.current.attach([big()]))
    expect(files.size).toBe(1)
    act(() => hook.current.unattach(hook.current.pending))
    expect(files.size).toBe(0)
  })
})
