// Import projects: the folders the user's engines worked in lately (the core's projects.suggested, from each engine's
// own history), each picked with a checkbox and made into a space of its own, named after its folder. Git repos start
// picked. Add folder… adds others: the desktop app's picker (several at once), or a typed path in a browser. The
// core's answer is kept here, outside the app's state, as only this dialog and Get started read it.
import { useEffect, useId, useState, useSyncExternalStore, type FormEvent } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ChatInfo, ClientMessage, CoreMessage, EngineInfo, SuggestedFolder } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { ROW_HOVER } from './row-states.ts'
import { ago } from './search.tsx'
import { nameTaken } from './sidebar.tsx'
import { engineName, folderName } from './state.ts'

let suggested: SuggestedFolder[] | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps the core's latest suggestions. */
export function receiveSuggestions(message: Extract<CoreMessage, { type: 'projects.suggested' }>) {
  suggested = message.folders
  listeners.forEach((listener) => listener())
}

/** For tests: forget the suggestions, as a new window would. */
export function resetSuggestions() {
  suggested = undefined
  listeners.forEach((listener) => listener())
}

/** The suggestions, asked for again each time `ask` turns true (undefined until the core answers once). */
export function useSuggestions(ask: boolean, connected: boolean, send: (m: ClientMessage) => void) {
  const folders = useSyncExternalStore(subscribe, () => suggested)
  useEffect(() => {
    if (ask && connected) send({ type: 'projects.suggest' })
  }, [ask, connected, send])
  return folders
}

/** What starts picked: git repos, and folders Kothar didn't look in (macOS guards them), which engines worked in. */
export const pickedAtFirst = (folder: SuggestedFolder) => folder.git !== false

const GUARDED_HINT = 'In a folder macOS protects, so Kothar looks inside only once you import it'
const TAKEN_HINT = `Another ${CHAT_NOUN.one} has this name. Importing makes this one too; rename either later.`
const ADDED_HINT = 'Added by you'

/** A project in the list: a suggestion, or a folder the user added. */
export type ProjectRow = SuggestedFolder & { added?: true }

/**
 * Which projects are listed and picked: the user's added folders first, then the suggestions; git repos and guarded
 * folders start picked (pickedAtFirst), added ones too. Shared by the Import projects dialog and any other step that
 * lists projects to bring over.
 */
export function useProjectPicks(folders: SuggestedFolder[] | undefined) {
  const [added, setAdded] = useState<ProjectRow[]>([])
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const rows: ProjectRow[] = [...added, ...(folders ?? []).filter((f) => !added.some((a) => a.path === f.path))]
  const chosen = picked ?? new Set([...added.map((a) => a.path), ...(folders ?? []).filter(pickedAtFirst).map((f) => f.path)])
  const toggle = (path: string) => {
    const next = new Set(chosen)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    setPicked(next)
  }
  const add = (paths: string[]) => {
    const fresh = paths.map((p) => p.trim()).filter((p) => p && !rows.some((r) => r.path === p))
    if (!fresh.length) return
    const now = new Date().toISOString()
    setAdded((list) => [...fresh.map((path) => ({ path, name: folderName(path), engines: [], at: now, added: true as const })), ...list])
    setPicked(new Set([...chosen, ...fresh]))
  }
  const reset = () => {
    setAdded([])
    setPicked(null)
  }
  const count = rows.filter((r) => chosen.has(r.path)).length
  return { rows, chosen, toggle, add, count, reset, added }
}

type ProjectListProps = {
  rows: ProjectRow[]
  chosen: ReadonlySet<string>
  toggle: (path: string) => void
  chats: Pick<ChatInfo, 'id' | 'name' | 'parentId' | 'extension'>[]
  engines: Pick<EngineInfo, 'id' | 'name'>[]
}

/** The projects as checkbox rows: name, git, a name another space has, path, and which engines worked there when. */
export function ProjectList({ rows, chosen, toggle, chats, engines }: ProjectListProps) {
  const engineLabel = (ids: string[]) => ids.map((id) => engineName(engines.find((e) => e.id === id) ?? { id })).join(', ')
  return (
    <ul
      className="-mr-14 -ml-4 flex min-h-0 flex-col gap-1 scroll-inset scroll-inset-tight overflow-y-auto py-2 pl-4"
      aria-label="Projects"
    >
      {rows.map((row) => (
        <li key={row.path}>
          <label className={`flex items-center gap-10 rounded px-4 py-4 text-sm ${ROW_HOVER}`}>
            <input
              type="checkbox"
              checked={chosen.has(row.path)}
              onChange={() => toggle(row.path)}
              aria-label={row.name}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-baseline gap-8">
                <span className="truncate font-medium">{row.name}</span>
                {row.git && <span className="shrink-0 text-xs text-faint">git</span>}
                {nameTaken(chats, row.name) && (
                  <Hint text={TAKEN_HINT}>
                    <span className="shrink-0 text-xs text-amber">Name taken</span>
                  </Hint>
                )}
              </span>
              <span className="truncate font-mono text-xs text-muted" title={row.path}>
                {row.path}
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-end text-xs text-faint">
              {row.added ? (
                <Hint text={ADDED_HINT}>
                  <span>Added</span>
                </Hint>
              ) : (
                <>
                  <span>{engineLabel(row.engines)}</span>
                  {row.git === undefined ? (
                    <Hint text={GUARDED_HINT}>
                      <span>{ago(row.at)}</span>
                    </Hint>
                  ) : (
                    <span>{ago(row.at)}</span>
                  )}
                </>
              )}
            </span>
          </label>
        </li>
      ))}
    </ul>
  )
}

type Props = {
  open: boolean
  close: () => void
  chats: Pick<ChatInfo, 'id' | 'name' | 'parentId' | 'extension'>[]
  engines: Pick<EngineInfo, 'id' | 'name'>[]
  connected: boolean
  send: (m: ClientMessage) => void
  /** The desktop app's picker, several folders at once; a browser types a path instead. */
  pickFolders?: (title?: string) => Promise<string[]>
}

export function ImportProjectsDialog({ open, close, chats, engines, connected, send, pickFolders }: Props) {
  const focus = useReturnFocus()
  const folders = useSuggestions(open, connected, send)
  const { rows, chosen, toggle, add, count, reset } = useProjectPicks(folders)
  const [typed, setTyped] = useState('')
  const [shown, setShown] = useState(false)
  const pathId = useId()
  // Each opening starts over: the suggestions as the core found them, git repos picked.
  if (open !== shown) {
    setShown(open)
    if (open) {
      reset()
      setTyped('')
    }
  }
  const addTyped = (e: FormEvent) => {
    e.preventDefault()
    add([typed])
    setTyped('')
  }
  const importPicked = () => {
    for (const row of rows) {
      if (chosen.has(row.path)) send({ type: 'chat.create', name: row.name, folders: [row.path] })
    }
    close()
  }

  return (
    <Dialog.Root open={open} onOpenChange={(o) => o || close()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 z-30 bg-backdrop" {...MOTION.fade} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={focus.remember}
              onCloseAutoFocus={focus.restore}
            >
              <m.div
                className="fixed inset-0 z-30 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(560px,calc(100vw-32px))] flex-col gap-12 overflow-hidden rounded-xl border bg-panel p-16 pt-14 text-text shadow-overlay"
                {...MOTION.pop}
              >
                <div className="flex flex-col gap-4">
                  <Dialog.Title className="display text-[16px] leading-[1.2]">Import projects</Dialog.Title>
                  <p className="text-sm text-muted">
                    Each folder becomes a {CHAT_NOUN.one}. Suggested from where your engines worked lately.
                  </p>
                </div>
                {folders === undefined && !rows.length ? (
                  <p className="text-sm text-muted">Looking for projects…</p>
                ) : !rows.length ? (
                  <p className="text-sm text-muted">No recent projects found. Add a folder instead.</p>
                ) : (
                  <ProjectList rows={rows} chosen={chosen} toggle={toggle} chats={chats} engines={engines} />
                )}
                {!pickFolders && (
                  <form className="flex gap-6" onSubmit={addTyped}>
                    <label htmlFor={pathId} className="sr-only">
                      Folder path
                    </label>
                    <input
                      id={pathId}
                      className="min-w-0 flex-1 font-mono text-sm"
                      value={typed}
                      placeholder="~/code/project"
                      spellCheck={false}
                      onChange={(e) => setTyped(e.target.value)}
                    />
                    <Button type="submit" disabled={!typed.trim()}>
                      Add folder
                    </Button>
                  </form>
                )}
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-8" data-dialog-buttons>
                  {pickFolders && (
                    <Button
                      type="button"
                      className="mr-auto"
                      disabled={!connected}
                      onClick={() => void pickFolders('Add project folders').then(add)}
                    >
                      Add folder…
                    </Button>
                  )}
                  <Dialog.Close asChild>
                    <Button type="button">Cancel</Button>
                  </Dialog.Close>
                  <Button variant="primary" disabled={!connected || !count} onClick={importPicked}>
                    Import {count} {count === 1 ? 'project' : 'projects'}
                  </Button>
                </div>
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}
