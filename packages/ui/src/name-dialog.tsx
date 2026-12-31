// New space: the dialog that names it. Out of launch code: main.tsx loads it late (late.ts), once the window is idle or
// when it first opens.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ChatInfo, ClientMessage } from '@kothar/core/shared'
import { Button, CHAT_NOUN, ErrorText, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { folderName } from './state.ts'
import type { NameRequest } from './sidebar.tsx'
import { onPairedDevice } from './paired-device.ts'

export type SpaceRefused = { request: number; message: string }

// Numbers each space asked for, so a refusal of an earlier one never shows on a later one.
let requests = 0

type NameDialogProps = {
  request: NameRequest | null
  /** Every chat, so a new space can say its name is taken and see when it has been made. */
  chats?: Pick<ChatInfo, 'id' | 'name' | 'parentId' | 'extension'>[]
  /** The core's last refusal of a space asked for here, by the number it was asked with (chat.create's request). */
  refused?: SpaceRefused
  /** The desktop app's folder picker; a browser types the path. */
  pickFolder?: (title?: string) => Promise<string | null>
  connected: boolean
  send: (m: ClientMessage) => void
  close: () => void
  /** Import from your setup instead: several folders at once, each its own space, and other apps' config. */
  importProjects?: () => void
}

/** Whether another space already has this name, ignoring case and spaces around it. */
export const nameTaken = (chats: NonNullable<NameDialogProps['chats']>, name: string) => {
  const wanted = name.trim().toLowerCase()
  return !!wanted && chats.some((c) => !c.parentId && !c.extension && c.name.trim().toLowerCase() === wanted)
}

/** New space: its name, then an optional folder that can fill the name in (not on a paired device: it's the computer's). Spaces are renamed in place, not here. */
export function NameDialog({ request, chats = [], refused, pickFolder, connected, send, close, importProjects }: NameDialogProps) {
  const [shown, setShown] = useState<NameRequest | null>(null)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [named, setNamed] = useState(false)
  // A space made with a folder waits for the core: it may refuse the folder, and the dialog stays open to say why.
  const [sent, setSent] = useState<{ request: number; known: Set<string> } | null>(null)
  if (request && request !== shown) {
    setShown(request)
    setName('')
    setFolder('')
    setNamed(false)
    setSent(null)
  }
  const focus = useReturnFocus()
  // A space just made takes focus in its message box, unless another dialog is still open under this one.
  const created = useRef(false)
  const takenId = useId()
  const errorId = useId()
  const taken = nameTaken(chats, name)
  const error = sent && refused?.request === sent.request ? refused.message : undefined
  const made = !!sent && !error && chats.some((c) => !sent.known.has(c.id))
  const waiting = !!sent && !error && !made
  useEffect(() => {
    if (!made) return
    created.current = true
    close()
  }, [made, close])
  const chooseFolder = (path: string) => {
    setFolder(path)
    setSent(null)
    if (!named) setName(path.trim() ? folderName(path.trim()) : '')
  }
  const pick = async () => {
    const picked = await pickFolder?.(`Choose a folder for the new ${CHAT_NOUN.one}`)
    if (picked) chooseFolder(picked)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!request || !connected || !name.trim() || waiting) return
    if (folder.trim()) {
      const asked = ++requests
      setSent({ request: asked, known: new Set(chats.map((c) => c.id)) })
      send({ type: 'chat.create', name, folders: [folder.trim()], request: asked })
      return
    } else send({ type: 'chat.create', name })
    created.current = true
    close()
  }
  return (
    <Dialog.Root open={!!request} onOpenChange={(open) => open || close()}>
        {request && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 bg-backdrop" {...MOTION.popup} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={() => {
                created.current = false
                focus.remember()
              }}
              onCloseAutoFocus={(e) => {
                if (created.current && !document.querySelector('[role="dialog"][data-state="open"]')) e.preventDefault()
                else focus.restore(e)
              }}
            >
              <m.form
                className="fixed inset-0 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(420px,calc(100vw-32px))] flex-col gap-12 scroll-inset overflow-y-auto rounded-xl border bg-panel pt-14 pr-2 pb-16 pl-16 text-text shadow-overlay"
                {...MOTION.popup}
                onSubmit={submit}
              >
                <Dialog.Title className="display text-[16px] leading-[1.2]">
                  New {CHAT_NOUN.one}
                </Dialog.Title>
                <div className="flex flex-col gap-4">
                  <label className="flex flex-col gap-4">
                    <span className="text-muted">Name</span>
                    <input
                      value={name}
                      aria-describedby={taken ? takenId : undefined}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        setName(e.target.value)
                        setNamed(true)
                      }}
                    />
                  </label>
                  {taken && (
                    <p id={takenId} className="text-sm text-muted">
                      A {CHAT_NOUN.one} with this name exists.
                    </p>
                  )}
                </div>
                {!onPairedDevice() && <div className="flex flex-col gap-4">
                  <label className="flex flex-col gap-4">
                    <span className="flex items-baseline gap-8">
                      <span className="text-muted">Work in a folder of yours</span>
                      <span className="text-sm text-faint">Optional</span>
                    </span>
                    <span className="flex gap-6">
                      <input
                        className="min-w-0 flex-1 font-mono text-sm"
                        value={folder}
                        placeholder="~/Documents/garden"
                        spellCheck={false}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? errorId : undefined}
                        onChange={(e) => chooseFolder(e.target.value)}
                      />
                      {pickFolder && (
                        <Button type="button" disabled={!connected} onClick={() => void pick()}>
                          Choose…
                        </Button>
                      )}
                    </span>
                  </label>
                  {/* Its room is always kept (a second line's too, where the dialog is narrow), so the dialog never jumps. */}
                  <div id={errorId} className="min-h-[1lh] max-[440px]:min-h-[2lh]">
                    {error && <ErrorText>{error}</ErrorText>}
                  </div>
                </div>}
                <div className="flex flex-wrap justify-end gap-8">
                  {importProjects && (
                    <Hint text="Folders, MCP servers, skills and instructions">
                      <Button type="button" variant="ghost" className="mr-auto -ml-12" disabled={!connected} onClick={importProjects}>
                        Import from your setup…
                      </Button>
                    </Hint>
                  )}
                  {/* Cancel and Create wrap as a pair, so a narrow window never leaves Create alone on a row. */}
                  <span className="ml-auto flex gap-8" data-dialog-buttons>
                    <Dialog.Close asChild>
                      {/* Ghost, so it never outweighs Create, the one main button (disabled-looking until there's a name). */}
                      <Button type="button" variant="ghost">
                        Cancel
                      </Button>
                    </Dialog.Close>
                    <Button variant="primary" disabled={!connected || !name.trim() || waiting}>
                      {waiting ? 'Creating…' : 'Create'}
                    </Button>
                  </span>
                </div>
              </m.form>
            </Dialog.Content>
          </Dialog.Portal>
        )}
    </Dialog.Root>
  )
}
