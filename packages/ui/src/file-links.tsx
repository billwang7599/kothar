// File links in a chat: a path an agent or the user mentions becomes a link once the core says it exists for the chat.
// Click opens it where the chat's file opener shows files (Changes), else in the user's editor; ⌘-click shows it in
// Finder; right-click offers the editor, a terminal at its folder, Finder and copying the path. A file the core finds
// outside the chat's folders is a link too, but a click only shows it in Finder; opening it in its app asks first
// (⌘-click or the menu's Open…). The core does the checking and the opening, so this works the same in the desktop
// app and a browser tab. On a paired device (paired-device.ts) nothing opens on the computer: a click shows a picture
// here, or the file in the chat's file opener, else copies its path.
import { createContext, memo, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ClientMessage, ContextItem, CoreMessage, WorkFolder } from '@kothar/core/shared'
import { ImageLightbox } from './chat-image.tsx'
import { windowChatImageUrl } from './connection.ts'
import { confirm, Hint, showToast } from './controls.tsx'
import { guessSection } from './context-parts.tsx'
import { ContextMenu, type MenuItem } from './menu.tsx'
import { splitByRefs, type FileRef } from './file-refs.ts'
import { onPairedDevice } from './paired-device.ts'
import { isMac } from './shortcuts.ts'
import type { ChatView } from './state.ts'

/* The answers to files.check, kept for the window: a path found stays a link; one not found is asked about again
 * after a while, since agents create files as they work. Each link subscribes to its own answer, so an answer
 * re-renders only the links that asked. */

const RECHECK_MS = 30_000
const BATCH_MS = 30
const MAX_BATCH = 200

type Answer = { path: string | null; outside?: true; at: number }
const answers = new Map<string, Answer>()
const pending = new Map<string, Set<string>>()
const listeners = new Set<() => void>()
let flush: ReturnType<typeof setTimeout> | undefined

const keyOf = (chatId: string, path: string) => `${chatId}\0${path}`
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function ask(chatId: string, path: string, send: (m: ClientMessage) => void) {
  const answer = answers.get(keyOf(chatId, path))
  if (answer && (answer.path || Date.now() - answer.at < RECHECK_MS)) return
  // Asked now: not a link until the answer comes, and not asked again for a while if it never does.
  answers.set(keyOf(chatId, path), { path: null, at: Date.now() })
  pending.set(chatId, (pending.get(chatId) ?? new Set()).add(path))
  flush ??= setTimeout(() => {
    flush = undefined
    for (const [id, paths] of pending) {
      const all = [...paths]
      for (let i = 0; i < all.length; i += MAX_BATCH) send({ type: 'files.check', chatId: id, paths: all.slice(i, i + MAX_BATCH) })
    }
    pending.clear()
  }, BATCH_MS)
}

/** Keeps the core's answer to files.check. */
export function fileLinksChecked(message: Extract<CoreMessage, { type: 'files.checked' }>) {
  const at = Date.now()
  const outside = new Set(message.outside)
  for (const [path, found] of Object.entries(message.paths)) {
    answers.set(keyOf(message.chatId, path), { path: found, ...(found && outside.has(path) && { outside: true as const }), at })
  }
  for (const listener of listeners) listener()
}

/** Forgets every answer (tests). */
export function forgetFileLinks() {
  answers.clear()
  pending.clear()
  if (flush) clearTimeout(flush)
  flush = undefined
}

/** Where paths are links: the chat they're checked for, and how to open them. Without it, paths stay text. */
type FileLinkScope = {
  chatId: string
  send: (m: ClientMessage) => void
  connected: boolean
  // What the editor item does (editorLabel), for the menu, and the hint when there's no viewer.
  editor: string
  // What a plain click does when an extension shows the chat's files (FileOpenerInfo.label), such as Open in Changes.
  viewer?: string
  // On a paired device: the git folders whose files the viewer shows itself (repoPaths). It hands any other file to the
  // editor, on the computer.
  repos?: readonly string[]
}
export const FileLinks = createContext<FileLinkScope | undefined>(undefined)

/** Text whose paths aren't links: a reply still typing out, where a half-typed path would be asked about. */
export function NoFileLinks({ children }: { children: ReactNode }) {
  return <FileLinks.Provider value={undefined}>{children}</FileLinks.Provider>
}

/** The git folders a chat works in, and its worktrees of them. */
export const repoPaths = (items: readonly ContextItem[] | undefined, line: readonly ChatView[]) => [
  ...(items ?? []).filter((item) => item.section === 'folders' && (item.git || item.gitMode) && !item.missing).map((item) => item.path),
  ...line.flatMap((chat) => Object.values(chat.worktrees ?? {}).map((worktree) => worktree.path)),
]

/** What a click does, for the menu and the hint: Open in Zed, Open with the default app. */
export function editorLabel(workFolder: Pick<WorkFolder, 'editor' | 'editors'>) {
  if (workFolder.editor === 'custom') return 'Open with your command'
  const name = workFolder.editors?.find((e) => e.id === workFolder.editor)?.name
  return name ? `Open in ${name}` : 'Open with the default app'
}

/** The core's answer for path in scope's chat, once it answers; asks if it hasn't been asked. */
function useAnswer(scope: Pick<FileLinkScope, 'chatId' | 'send'> | undefined, path: string) {
  const answer = useSyncExternalStore(subscribe, () => (scope ? answers.get(keyOf(scope.chatId, path)) : undefined))
  const { chatId, send } = scope ?? {}
  useEffect(() => {
    if (chatId && send) ask(chatId, path, send)
  }, [chatId, send, path])
  return answer
}

/** The absolute path the core found for path in scope's chat's folders, once it answers (not one outside them). */
export function useFound(scope: Pick<FileLinkScope, 'chatId' | 'send'> | undefined, path: string) {
  const answer = useAnswer(scope, path)
  return (!answer?.outside && answer?.path) || undefined
}

type LinkProps = Omit<FileRef, 'start' | 'end'> & { children: ReactNode }

/**
 * A path as a link, once the core finds it for the chat; until then, and outside a chat, just its text. A file outside
 * the chat's folders: a click shows it in Finder, and opening it in its app (⌘-click, Open…) asks first.
 */
export function FileLink({ path, line, col, children }: LinkProps) {
  const scope = useContext(FileLinks)
  const answer = useAnswer(scope, path)
  const found = answer?.path
  if (!scope || !found) return <>{children}</>
  if (onPairedDevice()) return <DeviceFileLink scope={scope} found={found} outside={answer.outside} line={line}>{children}</DeviceFileLink>
  const { chatId, send, connected, viewer } = scope
  const outside = answer.outside
  const open = (where?: 'editor' | 'terminal' | 'viewer' | 'finder') =>
    send({ type: 'file.open', chatId, path: found, ...(where !== 'finder' && line && { line, ...(col && { col }) }), ...(where ? { in: where } : { outside: true }) })
  const reveal = () => (outside ? open('finder') : send({ type: 'reveal', path: found }))
  const ask = async () => {
    if (await confirm({ text: `Open ${found.split('/').pop()}?`, body: "It's outside this chat's folders.", ok: 'Open' })) open()
  }
  const main = () => (outside ? reveal() : open(viewer ? 'viewer' : 'editor'))
  const click = (e: { metaKey: boolean; ctrlKey: boolean }) => {
    if (!connected) return
    if (isMac() ? e.metaKey : e.ctrlKey) void (outside ? ask() : reveal())
    else main()
  }
  const at = line ? `${found}:${line}${col ? `:${col}` : ''}` : found
  const finder = isMac() ? 'Show in Finder' : 'Show in folder'
  const mod = isMac() ? '⌘' : 'Ctrl+'
  return (
    <DrawnLink
      path={found}
      outside={outside}
      connected={connected}
      click={click}
      items={[
        ...(outside
          ? [
              { label: finder, run: reveal },
              { label: 'Open…', run: () => void ask() },
            ]
          : [
              ...(viewer ? [{ label: viewer, run: () => open('viewer') }] : []),
              { label: scope.editor, run: () => open('editor') },
              { label: 'Open folder in Terminal', run: () => open('terminal') },
              { label: finder, run: reveal },
            ]),
        { label: 'Copy path', run: () => void navigator.clipboard?.writeText(found) },
      ]}
      hint={
        outside
          ? `${finder}: ${found}. Outside this chat's folders. ${mod}click: Open…`
          : `${viewer ?? scope.editor}: ${at}. ${mod}click: ${finder}. Right-click for more.`
      }
    >
      {children}
    </DrawnLink>
  )
}

// The pictures the core serves to a chat (core file-links.ts CHAT_IMAGE_TYPES).
const PICTURE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i

/** A file link on a paired device: a click shows the file here, a picture or in the viewer, else copies its path. */
function DeviceFileLink({ scope, found, outside, line, children }: {
  scope: FileLinkScope
  found: string
  outside?: true
  line?: number
  children: ReactNode
}) {
  const [shown, setShown] = useState(false)
  const { chatId, send, connected, viewer, repos = [] } = scope
  const copy = {
    label: 'Copy path',
    run: () =>
      void navigator.clipboard.writeText(found).then(
        () => showToast({ message: 'Copied the path' }),
        () => showToast({ message: 'Couldn’t copy the path', kind: 'error' }),
      ),
  }
  const picture = !outside && PICTURE.test(found)
  // A folder isn't a file to view, so a path with no extension is copied.
  const views = !outside && viewer && guessSection(found) === 'files' && repos.some((repo) => found.startsWith(`${repo}/`))
  const items = [
    ...(picture ? [{ label: 'Show picture', run: () => setShown(true) }] : []),
    ...(views ? [{ label: viewer, run: () => send({ type: 'file.open', chatId, path: found, ...(line && { line }), in: 'viewer' }) }] : []),
    copy,
  ]
  return (
    <>
      <DrawnLink path={found} outside={outside} connected={connected} click={() => connected && items[0]!.run()} items={items} hint={`${items[0]!.label}: ${found}`}>
        {children}
      </DrawnLink>
      {picture && <ImageLightbox open={shown} onOpenChange={setShown} url={windowChatImageUrl(chatId, found)} title={found.split('/').pop()!} />}
    </>
  )
}

function DrawnLink({ path, outside, connected, click, items, hint, children }: {
  path: string
  outside?: true
  connected: boolean
  click: (e: { metaKey: boolean; ctrlKey: boolean }) => void
  items: MenuItem[]
  hint: string
  children: ReactNode
}) {
  return (
    <ContextMenu disabled={!connected} items={items}>
      <Hint text={<span className="wrap-break-word">{hint}</span>}>
        <span
          role="link"
          tabIndex={0}
          data-file-link={path}
          data-outside={outside}
          aria-disabled={!connected || undefined}
          className="cursor-pointer rounded-sm underline decoration-faint decoration-dotted underline-offset-2 hover:decoration-current focus-visible:outline-2 aria-disabled:cursor-default"
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            click(e)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !connected) return
            e.preventDefault()
            click(e)
          }}
        >
          {children}
        </span>
      </Hint>
    </ContextMenu>
  )
}

/** Plain text with its paths as links. Text with no path-like run renders as the string itself. */
export const LinkedText = memo(function LinkedText({ text }: { text: string }) {
  const scope = useContext(FileLinks)
  if (!scope) return <>{text}</>
  const parts = splitByRefs(text)
  if (parts.length === 1 && typeof parts[0] === 'string') return <>{text}</>
  return (
    <>
      {parts.map((part, i) =>
        typeof part === 'string' ? (
          part
        ) : (
          <FileLink key={i} path={part.path} line={part.line} col={part.col}>
            {text.slice(part.start, part.end)}
          </FileLink>
        ),
      )}
    </>
  )
})
