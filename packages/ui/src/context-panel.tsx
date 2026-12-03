import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import {
  allowsAll,
  ASK_FIRST_COMMANDS,
  editsAnywhere,
  CONTEXT_SECTIONS,
  FOLDER_MODES,
  GLOBAL_CONTEXT,
  PERMISSION_SWITCHES,
  sshHostsOf,
  switchedOn,
  type ClientMessage,
  type CommandInfo,
  type StatusLineInfo,
  type ContextItem,
  type ContextSection,
  type ExtensionInfo,
  type FolderMode,
  type PanelTab as ExtensionTab,
  type PermissionSwitch,
  type PermissionSwitches,
  type Setup,
  type WorkFolder,
  type Worktree,
} from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, confirm, ErrorText, Hint, MOTION, PanelToggle, Select, showToast, Switch, useSettled } from './controls.tsx'
import { ask, clearAgentsDraft, keepAgentsDraft, loadAgentsDraft, saveAgents } from './context-saves.ts'
import type { ExtensionView } from '@kothar/extension-api'
import { CopyRow } from './folder-copies.tsx'
import { usePathsShown } from './paths.ts'
import { showReportsIn, showStepsIn, useReportsShown, useStepsShown } from './steps.ts'
import { ResizeHandle, usePanelWidth } from './panel-width.tsx'
import { PanelHeading, PanelTabs, withoutTabHeading, type TabEntry } from './panel-tabs.tsx'
import { revealLater } from './search.tsx'
import { ExtensionViewer, SettingsLinkContext, TONES, whileStale } from './extension-view.tsx'
import { SETUP_HINT } from './setups-page.tsx'
import { SSH_HOSTS_ABOUT, SSH_HOSTS_LABEL, SshHostsEditor } from './ssh-hosts.tsx'
import { chooseSideTab, extensionTabId, showPanelTab, showPermission, usePanelTab, usePermissionShown } from './panel-tab.ts'
import { arrange, movePanel, sideItems, useSides } from './panel-sides.ts'
import { rowEntries, showIcon, useIconChoices, useRowItems } from './icon-visibility.ts'
import { sideEntries } from './extension-popups.tsx'
import { useBindings } from './shortcuts.ts'
import { folderName, lineOf, panelKey, terminalKey, type ChatView, type State } from './state.ts'

export const SECTIONS: Record<ContextSection, { label: string; about: string; inherited: string }> = {
  agents: {
    label: 'AGENTS.md',
    about: 'Instructions: the global ones first, then each chat’s from the top down',
    inherited: 'The global AGENTS.md, and for a worker, its parent’s',
  },
  folders: {
    label: 'Folders',
    about:
      'Each folder’s AGENTS.md is read in. A git folder is checked out in the work folder on a branch of its own, ' +
      'from its last commit, so changes you haven’t committed aren’t in it, and agents work and commit there; for any ' +
      'other folder, its mode sets whether agents write in it',
    inherited: `The folders of the ${CHAT_NOUN.many} above, with their AGENTS.md`,
  },
  files: {
    label: 'Files',
    about: 'Text is pasted in full into the instructions; other files go by path',
    inherited: `The files of the ${CHAT_NOUN.many} above`,
  },
}
export const PERMISSIONS: Record<PermissionSwitch, { label: string; about: string; amberWhileOn?: true }> = {
  allowAll: {
    label: 'Allow all',
    about:
      'On: no sandbox, and every request is approved without asking, logins and keys included, and so are merging or ' +
      'discarding a worker’s changes and an agent’s forget. Only folders set to Read only stay read only. The other ' +
      'switches are kept for when you turn it off. From the chat’s next message.',
    amberWhileOn: true,
  },
  editAnywhere: {
    label: 'Allow edits outside the work folder, asking first',
    about:
      'On: no sandbox, and edits outside the work folder and the folders set to Edit in place ask you first. Off: ' +
      'agents write only in the chat’s folder in the work folder and in folders set to Edit in place, and edits ' +
      'elsewhere are denied. From the chat’s next message.',
    amberWhileOn: true,
  },
  autoRunCommands: {
    label: 'Run commands without asking',
    about:
      'Agents run shell commands without asking you first, but only while the chat is sandboxed: with Allow edits ' +
      'outside the work folder, asking first, on, or on a system Kothar can’t sandbox, every command asks but plain reads.',
  },
  autoNetworkCommands: {
    label: 'Run network commands without asking',
    about:
      `Agents also run commands that publish or reach the network (${ASK_FIRST_COMMANDS.join(', ')}) without ` +
      'asking you first. Only matters while Run commands without asking is on; off, those commands ask.',
  },
  autoEnvCommands: {
    label: 'Let commands use .env files without asking',
    about:
      '.env files often hold keys and passwords. On: sandboxed commands that read or edit a project’s .env files, ' +
      'and reads of them, run without asking you first. SSH keys, other logins and Kothar’s saved accounts still ' +
      'ask. Only matters while Run commands without asking is on.',
  },
  autoFetch: {
    label: 'Fetch web pages without asking',
    about: 'Agents read web pages and search the web without asking you first.',
  },
  autoRead: {
    label: 'Read anywhere without asking',
    about:
      'Agents read and search files outside the work folder, and run commands that only read (ls, cat, grep, ' +
      'git status, git log…), without asking, sandboxed or not. Logins and keys still ask: ~/.ssh, ~/.aws, ' +
      '~/.gnupg, ~/.config/gh, Keychains, .netrc, .env files (unless Let commands use .env files without asking lets ' +
      'them through) and Kothar’s saved accounts.',
  },
}
// Switches few people change, folded under More until opened.
export const MORE_SWITCHES: readonly PermissionSwitch[] = ['autoEnvCommands', 'autoFetch']
// The everyday switches, shown unfolded above Allow all. While Allow all is on they're folded away: kept, but not used.
export const switchesShown = (allowAll: boolean) =>
  allowAll ? [] : PERMISSION_SWITCHES.filter((name) => name !== 'allowAll' && !MORE_SWITCHES.includes(name))
// The heading of Allow all's own group, below the everyday switches.
export const ALLOW_ALL_GROUP = 'Skip every check'
// What Allow all does, shown under it while it's on.
export const ALLOW_ALL_ON = 'No sandbox, and every request is approved without asking, logins and keys included.'

/** Turns Allow all on only once the user says yes in a danger confirm; turning it off never asks. */
export async function setAllowAll(enabled: boolean, scope: string, apply: (enabled: boolean) => void) {
  const body =
    'Agents run without the sandbox, and every request is approved without asking: logins and keys, merging or ' +
    'discarding a worker’s changes, and forget. Only folders set to Read only stay read only.'
  if (enabled && !(await confirm({ text: `Allow everything ${scope}?`, body, ok: 'Allow all', danger: true }))) return
  apply(enabled)
}

/** The switches in MORE_SWITCHES, folded under "More" (saying how many are on or set here, so none hides unseen). */
export function MoreSwitches({ on, setHere = 0, children }: { on: number; setHere?: number; children: ReactNode }) {
  const counts = [...(on > 0 ? [`${on} on`] : []), ...(setHere > 0 ? [`${setHere} set here`] : [])]
  return (
    <details className="group">
      <summary className="flex min-h-24 w-fit cursor-pointer list-none items-center gap-6 text-sm text-muted hover:text-text">
        <Chevron />
        More{counts.length > 0 && ` (${counts.join(' · ')})`}
      </summary>
      <div className="mt-8 flex flex-col gap-8">{children}</div>
    </details>
  )
}
export const FOLDED_SWITCHES = `The other ${PERMISSION_SWITCHES.length - 1} switches and the allowed SSH hosts are kept, but not used while Allow all is on.`
const PERMISSIONS_HINT =
  'Each switch follows Settings → Permissions, or for a worker, its space. Changing one here sets it for this chat only ' +
  'and says Set here. Picking the value it would get anyway follows Settings or the space again.'
const EMPTY_SECTION: Record<ContextSection, string> = {
  agents: '',
  folders: 'No folders.',
  files: 'No files.',
}
/** What an empty AGENTS.md says: the global one, and a space's own. */
export const AGENTS_EMPTY = {
  global: 'Empty. Instructions here go to every agent, in every space.',
  own: 'Empty. Instructions here go to every agent in this space.',
  worker: 'Empty. Instructions here go to this worker only.',
}
const GLOBAL_SOURCE = 'Global'
const THIS_CHAT = 'This chat'
const GLOBAL_HINT = 'Every chat gets this. Editing it here changes it everywhere.'
const CHAT_INTRO = 'Each message gets the items that are on, the global AGENTS.md first.'
const PILL = 'shrink-0 rounded-full bg-raised px-8 py-2 text-xs font-normal text-muted'
const NOT_FOUND = 'ml-6 shrink-0 self-center rounded-full bg-amber/10 px-8 py-2 text-xs font-normal text-amber'
const FOLDER_MODE_UI: Record<FolderMode, { label: string; about: string }> = {
  edit: {
    label: 'Edit in place',
    about:
      'Agents write in this folder itself, still sandboxed. Logins, keys and .env files in it still ask. It has no ' +
      'git history, so an edit can’t be undone.',
  },
  copy: {
    label: 'Work on a copy',
    about:
      'Kothar copies this folder into the work folder once, and agents write only there. You review their changes ' +
      'and copy them back. node_modules and .git folders inside it aren’t copied.',
  },
  readOnly: { label: 'Read only', about: 'Agents read this folder but never write in it.' },
}
export const EDIT_IN_PLACE_WARNING = 'Agents write in this folder itself, and with no git history an edit can’t be undone.'
const FOLDER_MODE_HINT ='A pick here is for this chat and the workers it starts. From the chat’s next message.'
const COLLAPSED_KEY = 'kothar.contextCollapsed'
const PREVIEW = 'scroll-inset scroll-inset-tight max-h-160 overflow-auto rounded border bg-bg px-8 py-6 font-mono text-xs whitespace-pre-wrap text-muted'

type ItemProps = {
  item: ContextItem
  chatId: string
  source: string
  readOnly: boolean
  send: (m: ClientMessage) => void
}

type TerminalErrors = State['terminalErrors']

function TerminalIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M4.5 6.25 6.75 8 4.5 9.75M8.5 10h3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Opens the user's terminal app at a folder; the core does it, so it works in a browser tab too. */
function TerminalButton({ chatId, path, what, disabled, send }: {
  chatId: string
  path: string
  what: string
  disabled?: boolean
  send: (m: ClientMessage) => void
}) {
  return (
    <Hint text="Open in Terminal">
      <Button
        variant="ghost"
        size="icon"
        className="relative grid shrink-0 place-items-center"
        aria-label={`Open ${what} in Terminal`}
        disabled={disabled}
        onClick={() => send({ type: 'terminal.open', chatId, path })}
      >
        <TerminalIcon />
      </Button>
    </Hint>
  )
}

function TerminalError({ chatId, path, errors }: { chatId: string; path: string; errors?: TerminalErrors }) {
  const error = errors?.[terminalKey(chatId, path)]
  return error ? <p className="text-xs leading-[normal] wrap-anywhere text-red">{error}</p> : null
}

function useCollapsed(item: ContextItem) {
  const key = item.from === GLOBAL_CONTEXT ? GLOBAL_CONTEXT : item.path
  const saved = (): string[] => {
    try {
      const keys = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
      return Array.isArray(keys) ? keys : []
    } catch {
      return []
    }
  }
  const [collapsed, setCollapsed] = useState(() => saved().includes(key))
  const toggle = () => {
    const others = saved().filter((k) => k !== key)
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed ? others : [...others, key]))
    setCollapsed(!collapsed)
  }
  return { collapsed, toggle }
}

/** Where a card's item comes from, in the words every card uses. */
const sourceWords = (item: ContextItem, chatId: string, source: string) =>
  item.from === chatId ? THIS_CHAT : item.from === GLOBAL_CONTEXT ? GLOBAL_SOURCE : `From ${source}`

/** A card's name and fold button; its click area stretches over the whole header row, under the row's own controls. */
function CardToggle({ name, collapsed, toggle }: { name: string; collapsed: boolean; toggle: () => void }) {
  return (
    <button
      className="group flex min-h-24 min-w-0 items-center gap-6 text-left font-semibold after:absolute after:inset-0"
      aria-expanded={!collapsed}
      aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${name}`}
      data-open={!collapsed || undefined}
      onClick={toggle}
    >
      <Chevron />
      <span className="truncate">{name}</span>
    </button>
  )
}

function CardBody({ collapsed, className, children }: { collapsed: boolean; className: string; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {!collapsed && (
        <m.div {...MOTION.collapse}>
          <div className={`flex flex-col ${className}`}>{children}</div>
        </m.div>
      )}
    </AnimatePresence>
  )
}

/** How long typing pauses before an AGENTS.md saves. */
export const AGENTS_SAVE_MS = 600

type SaveState = { saving: boolean; saved: boolean; error?: string }

/** Saves an AGENTS.md as it's typed, and asks keep mine or use theirs when the file changes under unsaved typing. */
function useAgentsAutosave({ item, writable, send }: { item: ContextItem; writable: boolean; send: (m: ClientMessage) => void }) {
  const global = item.from === GLOBAL_CONTEXT
  const path = item.path
  const [start] = useState(() => {
    const kept = writable ? loadAgentsDraft(path) : undefined
    if (!kept || kept.text === item.text) return { text: item.text, base: item.text, theirs: undefined }
    return { text: kept.text, base: kept.base, theirs: kept.base === item.text ? undefined : item.text }
  })
  const [text, setText] = useState(start.text)
  const [base, setBase] = useState(start.base)
  const [theirs, setTheirs] = useState<string | undefined>(start.theirs)
  const [save, setSave] = useState<SaveState>({ saving: false, saved: false })
  // Sent texts not yet echoed back, so a save's own echo isn't taken for an outside change.
  const sent = useRef(new Set<string>())
  const [was, setWas] = useState(item.text)
  if (item.text !== was) {
    setWas(item.text)
    if (item.text === text || sent.current.has(item.text)) {
      sent.current.delete(item.text)
      setBase(item.text)
    } else if (text === base) {
      setText(item.text)
      setBase(item.text)
      setTheirs(undefined)
    } else setTheirs(item.text)
  }
  const dirty = writable && text !== base && theirs === undefined
  const target = global ? ({ global: true } as const) : { chatId: item.from }
  const write = (value: string, over: string) => {
    sent.current.add(value)
    setSave({ saving: true, saved: false })
    saveAgents(send, target, path, { text: value, base: over }, (error, current) => {
      sent.current.delete(value)
      if (current !== undefined) {
        setTheirs(current)
        return setSave({ saving: false, saved: false })
      }
      setSave(error ? { saving: false, saved: false, error } : { saving: false, saved: true })
      if (!error) setBase(value)
    })
  }
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => write(text, base), AGENTS_SAVE_MS)
    return () => clearTimeout(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- write is a fresh closure each render
  }, [dirty, text, base])
  const latest = useRef({ dirty, text, base, target })
  // oxlint-disable-next-line react/refs -- the latest values, for a flush on leaving
  latest.current = { dirty, text, base, target }
  useEffect(() => {
    const flush = () => {
      const { dirty, text, base, target } = latest.current
      if (dirty && !sent.current.has(text)) saveAgents(send, target, path, { text, base })
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [path, send])
  const edit = (value: string) => {
    setText(value)
    setSave({ saving: false, saved: false })
    if (value === base) clearAgentsDraft(path)
    else keepAgentsDraft(path, { text: value, base })
  }
  const keepMine = () => {
    const outside = theirs ?? base
    setBase(outside)
    setTheirs(undefined)
    keepAgentsDraft(path, { text, base: outside })
    write(text, outside)
  }
  const useTheirs = () => {
    const outside = theirs ?? base
    setText(outside)
    setBase(outside)
    setTheirs(undefined)
    setSave({ saving: false, saved: false })
    clearAgentsDraft(path)
  }
  return { text, edit, save, theirs, keepMine, useTheirs }
}

function SaveStatus({ save, theirs, keepMine, useTheirs }: Pick<ReturnType<typeof useAgentsAutosave>, 'save' | 'theirs' | 'keepMine' | 'useTheirs'>) {
  if (theirs !== undefined) {
    return (
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4 text-xs text-amber" role="status">
        <span className="min-w-0 flex-1">Changed outside Kothar while you were typing.</span>
        <span className="flex gap-6">
          <Button size="small" onClick={keepMine}>
            Keep mine
          </Button>
          <Button size="small" onClick={useTheirs}>
            Use theirs
          </Button>
        </span>
      </div>
    )
  }
  if (save.error) return <ErrorText>Not saved: {save.error}</ErrorText>
  return (
    <span className="min-h-16 text-xs text-faint" role="status" aria-live="polite">
      {save.saving ? 'Saving…' : save.saved ? 'Saved' : ''}
    </span>
  )
}

function AgentsCard({ item, chatId, source, readOnly, send, worker }: ItemProps & { worker?: boolean }) {
  const { collapsed, toggle } = useCollapsed(item)
  const paths = usePathsShown()
  const own = item.from === chatId
  const global = item.from === GLOBAL_CONTEXT
  const writable = (own || global) && !readOnly
  const { text, edit, save, theirs, keepMine, useTheirs } = useAgentsAutosave({ item, writable, send })
  const dim = item.enabled ? '' : 'opacity-55'
  return (
    <div className={`mb-8 flex flex-col rounded-lg border p-10 ${item.enabled && (own || global) ? 'bg-bg shadow-raised' : ''}`}>
      <div className="relative flex min-h-28 items-center justify-between gap-8">
        <span className={`flex min-w-0 items-center gap-6 ${dim}`}>
          <Hint text={global && GLOBAL_HINT} align="start">
            <span className="flex min-w-0">
              <CardToggle name={sourceWords(item, chatId, source)} collapsed={collapsed} toggle={toggle} />
            </span>
          </Hint>
        </span>
        <Switch
          label={`Use the AGENTS.md of ${source}`}
          checked={item.enabled}
          disabled={readOnly}
          onChange={(enabled) => send({ type: 'context.set', chatId, path: item.path, enabled })}
        />
      </div>
      <CardBody collapsed={collapsed} className="gap-6 pt-6">
        {paths.context && (
          <span className="font-mono text-xs leading-[normal] wrap-anywhere text-faint">
            {item.path}
          </span>
        )}
        <textarea
          className={`resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent read-only:bg-transparent read-only:text-muted ${own || global ? 'min-h-96' : 'min-h-36'} ${dim}`}
          value={text}
          rows={own || global ? 6 : 2}
          spellCheck={false}
          readOnly={!writable}
          aria-label={`AGENTS.md of ${source}`}
          placeholder={
            global
              ? AGENTS_EMPTY.global
              : own
                ? AGENTS_EMPTY[worker ? 'worker' : 'own']
                : 'Empty'
          }
          onChange={(e) => edit(e.target.value)}
        />
        {writable && <SaveStatus save={save} theirs={theirs} keepMine={keepMine} useTheirs={useTheirs} />}
      </CardBody>
    </div>
  )
}

/** A Context section's heading, with how many of its items are gone from disk. */
function SectionHeading({ label, missing }: { label: string; missing: number }) {
  return (
    <h3 className="mb-8 font-semibold">
      {label}
      {missing > 0 && <span className="font-normal text-amber"> · {missing} not found</span>}
    </h3>
  )
}

/** Each path's card title: its base name, with parent folders added while that still matches another path's. */
export function distinctNames(paths: string[]): Map<string, string> {
  const parts = paths.map((path) => path.split('/').filter(Boolean))
  const tail = (segments: string[], count: number) => segments.slice(-count).join('/')
  return new Map(
    paths.map((path, i) => {
      const own = parts[i]!
      let count = 1
      while (count < own.length && parts.some((other, j) => j !== i && tail(other, count) === tail(own, count))) count++
      return [path, tail(own, count) || path]
    }),
  )
}

/** Removes a folder or file of the chat's own, with an Undo that puts it back with its place, switch and mode. */
function removeItem(send: (m: ClientMessage) => void, chatId: string, item: ContextItem, index: number) {
  const section = item.section === 'folders' ? 'folders' : 'files'
  send({ type: 'context.remove', chatId, section, path: item.path })
  const restore = { index, enabled: item.enabled, ...(item.mode && !item.git && { mode: item.mode }) }
  showToast({
    message: `Removed ${folderName(item.path)}`,
    action: { label: 'Undo', run: () => send({ type: 'context.add', chatId, section, path: item.path, restore }) },
  })
}

function PathCard({
  item,
  chatId,
  source,
  readOnly,
  send,
  worktree,
  terminalErrors,
  connected,
  place,
  name = folderName(item.path),
}: ItemProps & { worktree?: Worktree; terminalErrors?: TerminalErrors; connected: boolean; place: number; name?: string }) {
  const folder = item.section === 'folders'
  const own = item.from === chatId
  const preview = item.section === 'folders' ? 'AGENTS.md' : 'Contents'
  const { collapsed, toggle } = useCollapsed(item)
  const paths = usePathsShown()
  return (
    <div className={`mb-8 flex flex-col rounded-lg border px-10 py-8 ${item.enabled && own ? 'bg-bg shadow-raised' : ''}`}>
      <div className="relative flex min-h-28 items-center gap-8">
        <span className={`flex min-w-0 flex-1 items-center gap-6 ${item.enabled ? '' : 'opacity-55'}`}>
          <Hint text={!paths.context && item.path} align="start">
            <span className="flex min-w-0">
              <CardToggle name={name} collapsed={collapsed} toggle={toggle} />
            </span>
          </Hint>
          <Hint text={sourceWords(item, chatId, source)} whenCut>
            <span className={`${PILL} max-w-[50%] truncate`} data-source-pill>
              {sourceWords(item, chatId, source)}
            </span>
          </Hint>
          {item.missing && (
            <Hint text="Kothar can't find this path. Agents don't get it until it's back.">
              <span className={`relative ${NOT_FOUND}`}>Not found</span>
            </Hint>
          )}
        </span>
        {folder && !item.missing && (
          <TerminalButton chatId={chatId} path={item.path} what={item.path} disabled={!connected} send={send} />
        )}
        {own && (
          <Hint text="Remove from this chat's context">
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              aria-label={`Remove ${item.path}`}
              disabled={readOnly}
              onClick={() => removeItem(send, chatId, item, place)}
            >
              ×
            </Button>
          </Hint>
        )}
        <Switch
          label={`Use ${item.path}`}
          checked={item.enabled}
          disabled={readOnly}
          onChange={(enabled) => send({ type: 'context.set', chatId, path: item.path, enabled })}
        />
      </div>
      {folder && item.mode && <FolderModeRow item={item} mode={item.mode} chatId={chatId} disabled={readOnly} send={send} />}
      {folder && item.unborn && (
        <span className={`pt-4 text-xs text-muted ${item.enabled ? '' : 'opacity-55'}`}>
          Git repo with no commits yet: checked out from the first message after its first commit
        </span>
      )}
      {folder && item.mode === 'copy' && !item.blocked && (
        <CopyRow chatId={chatId} path={item.path} copy={item.copy} disabled={readOnly} send={send} />
      )}
      {folder && <TerminalError chatId={chatId} path={item.path} errors={terminalErrors} />}
      <CardBody collapsed={collapsed} className="gap-4 pt-4">
        {paths.context && (
          <span className="font-mono text-xs leading-[normal] wrap-anywhere text-faint">
            {item.path}
          </span>
        )}
        {worktree && (
          <div className="flex items-center gap-4">
            <span className="min-w-0 text-xs leading-[normal] wrap-anywhere text-muted">
              Checked out at <span className="font-mono">{worktree.path}</span> on{' '}
              <span className="font-mono">{worktree.branch}</span>
            </span>
            <TerminalButton
              chatId={chatId}
              path={worktree.path}
              what={`the checkout ${worktree.path}`}
              disabled={!connected}
              send={send}
            />
          </div>
        )}
        {worktree && <TerminalError chatId={chatId} path={worktree.path} errors={terminalErrors} />}
        <div className="flex flex-wrap items-start gap-x-6 gap-y-4 text-xs text-faint" data-pill-row>
          {item.section === 'files' && !item.missing && (
            <span className={PILL}>{item.binary ? 'By path' : 'Pasted in full'}</span>
          )}
          {item.binary || item.missing ? null : item.text.trim() ? (
            <details className="group min-w-0 flex-1">
              <summary className="flex w-fit list-none items-center gap-4 py-2 hover:text-text">
                <Chevron />
                {preview}
              </summary>
              <pre className={PREVIEW}>{item.text}</pre>
            </details>
          ) : (
            <span className="py-2">{item.section === 'folders' ? 'No AGENTS.md' : 'Empty'}</span>
          )}
        </div>
      </CardBody>
    </div>
  )
}

/** How agents may write in a folder that isn't a git repo: its mode, or why Kothar keeps it read only. */
export function FolderModeRow({ item, mode, chatId, disabled, send }: {
  item: ContextItem
  mode: FolderMode
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-8 gap-y-4 pt-6 text-sm ${item.enabled ? '' : 'opacity-55'}`}>
      {/* The label never shrinks, so a long reason wraps beside it instead of drawing over it. */}
      <span className={`shrink-0 text-muted ${item.blocked ? '' : 'flex-1'}`}>Mode</span>
      {item.blocked ? (
        <span className="min-w-0 flex-1 text-right text-xs text-muted">{blockedText(item.blocked)}</span>
      ) : (
        <Select
          variant="chip"
          label={`Mode of ${item.path}`}
          value={mode}
          disabled={disabled}
          hint={`${FOLDER_MODE_UI[mode].about} ${FOLDER_MODE_HINT}`}
          options={FOLDER_MODES.map((value) => ({ value, label: FOLDER_MODE_UI[value].label }))}
          onChange={(value) => send({ type: 'context.folderMode', chatId, path: item.path, mode: value as FolderMode })}
        />
      )}
      {!item.blocked && mode === 'edit' && <p className="basis-full text-xs text-amber">{EDIT_IN_PLACE_WARNING}</p>}
    </div>
  )
}

/** What the desktop app adds: the system's own folder and file pickers, and real paths for dropped files. */
export type Pickers = {
  pickFolder(title?: string): Promise<string | null>
  pickFiles(title?: string): Promise<string[]>
  pathForFile(file: File): string
}

const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

/** Paths dropped from the file manager, sorted into folders and files. An item that can't tell is a file. */
export function droppedPaths(data: DataTransfer, pathForFile: Pickers['pathForFile']) {
  const found: Record<'folders' | 'files', string[]> = { folders: [], files: [] }
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    const path = file && pathForFile(file)
    if (!path) continue
    found[item.webkitGetAsEntry?.()?.isDirectory ? 'folders' : 'files'].push(path)
  }
  return found
}

function AddPath({ section, chatId, disabled, send, pickers }: {
  section: 'folders' | 'files'
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
  pickers?: Pickers
}) {
  const [path, setPath] = useState('')
  // In the desktop app the system picker comes first and typing is the fallback; a browser tab can only type.
  const [typing, setTyping] = useState(!pickers)
  const [error, setError] = useState<string>()
  const [adding, setAdding] = useState<string>()
  const what = section === 'folders' ? 'folder' : 'file'
  const errorId = useId()
  const add = (path: string, done?: () => void) => {
    setError(undefined)
    ask(send, { type: 'context.add', chatId, section, path }, (problem) => {
      setAdding((current) => (current === path ? undefined : current))
      if (problem) setError(problem)
      else done?.()
    })
  }
  const closeTyping = () => {
    setPath('')
    setError(undefined)
    if (pickers) setTyping(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const typed = path.trim()
    if (disabled || !typed || adding) return
    setAdding(typed)
    add(typed, () => {
      setPath((current) => (current.trim() === typed ? '' : current))
      if (pickers) setTyping(false)
    })
  }
  const pick = async () => {
    if (!pickers) return
    if (section === 'files') {
      for (const picked of await pickers.pickFiles('Add files')) add(picked)
      return
    }
    const picked = await pickers.pickFolder('Add a folder')
    if (picked) add(picked)
  }
  const form = typing && (
    <form className="flex flex-col gap-4" onSubmit={submit}>
      <div className="flex gap-6">
        <input
          className="min-w-0 flex-1 font-mono text-sm"
          aria-label={`Add a ${what} by path`}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={section === 'folders' ? '/path/to/folder' : '/path/to/file.md'}
          value={path}
          spellCheck={false}
          disabled={disabled}
          autoFocus={!!pickers}
          onChange={(e) => {
            setPath(e.target.value)
            setError(undefined)
          }}
          onKeyDown={(e) => e.key === 'Escape' && pickers && (e.preventDefault(), closeTyping())}
        />
        <Button disabled={disabled || !path.trim() || !!adding}>{pickers ? 'Add' : `Add ${what}`}</Button>
      </div>
      {error && (
        <div id={errorId}>
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </form>
  )
  if (!pickers) return form
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-6">
        <Button type="button" disabled={disabled} onClick={() => void pick()}>
          {section === 'folders' ? 'Add folder…' : 'Add files…'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="small"
          className="text-muted"
          aria-expanded={typing}
          disabled={disabled}
          onClick={() => (typing ? closeTyping() : setTyping(true))}
        >
          Type a path
        </Button>
      </div>
      {form}
      {!typing && error && <ErrorText>{error}</ErrorText>}
    </div>
  )
}

/** In the desktop app, folders and files dropped on the Context tab are added to the chat's context. */
function useDropPaths(add: ((dropped: ReturnType<typeof droppedPaths>) => void) | undefined, pickers?: Pickers) {
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  if (!add || !pickers) return { over: false, handlers: {} }
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth.current++
      setOver(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (!carriesFiles(e) || --depth.current > 0) return
      setOver(false)
    },
    onDragOver: (e: DragEvent) => carriesFiles(e) && e.preventDefault(),
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth.current = 0
      setOver(false)
      add(droppedPaths(e.dataTransfer, pickers.pathForFile))
    },
  }
  return { over, handlers }
}

const STEPS_LABEL = 'Thinking and tool calls'
const REPORTS_LABEL = 'Worker reports'
function FoldPicker({ label, shown, choose }: { label: string; shown: boolean; choose: (shown: boolean) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-6 rounded-lg border px-10 py-8">
      <span className="min-w-0 flex-1">{label}</span>
      <Select
        label={label}
        value={shown ? 'on' : 'off'}
        options={[
          { value: 'on', label: 'Unfolded' },
          { value: 'off', label: 'Folded' },
        ]}
        onChange={(value) => choose(value === 'on')}
      />
    </div>
  )
}

const NO_SETUP = 'none:'

/** The setup this chat uses, at the top of the General tab. */
function SetupPicker({ chat, setups, disabled, send, openSetups }: {
  chat: ChatView
  setups: Setup[]
  disabled: boolean
  send: (m: ClientMessage) => void
  openSetups?: () => void
}) {
  const current = setups.find((s) => s.id === chat.setup)
  return (
    <section className="flex flex-col gap-6" aria-label="Setup">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-6 rounded-lg border px-10 py-8">
        <span className="min-w-0 flex-1">Setup</span>
        <Select
          label="Setup"
          value={current?.id ?? NO_SETUP}
          disabled={disabled || (!setups.length && !current)}
          options={[{ value: NO_SETUP, label: 'None' }, ...setups.map((s) => ({ value: s.id, label: s.name }))]}
          onChange={(value) =>
            send({ type: 'chat.setSetup', chatId: chat.id, ...(value !== NO_SETUP && { setup: value }) })
          }
        />
      </div>
      {openSetups && (
        <Button variant="ghost" size="small" className="w-fit" onClick={openSetups}>
          {setups.length ? 'Edit setups…' : 'Make a setup…'}
        </Button>
      )}
      <About intro={SETUP_HINT} notes={[]} title="How setups work" />
    </section>
  )
}

function ViewPickers({ chatId }: { chatId: string }) {
  const steps = useStepsShown(chatId)
  const reports = useReportsShown(chatId)
  return (
    <section className="flex flex-col gap-6" aria-label="View">
      <FoldPicker label={STEPS_LABEL} shown={steps} choose={(shown) => showStepsIn(chatId, shown)} />
      <FoldPicker label={REPORTS_LABEL} shown={reports} choose={(shown) => showReportsIn(chatId, shown)} />
    </section>
  )
}

/** Where a chat's switch comes from while it sets none: the nearest chat above it that sets one, else Settings. */
export const defaultSource = (name: PermissionSwitch, above: ChatView[]) =>
  above.find((c) => c[name] !== undefined)?.name ?? 'Settings'

/** What agents in a chat may do, in one line, from what its switches and enabled folders resolve to. */
export function accessSummary(layers: PermissionSwitches[], workFolder: WorkFolder, items: ContextItem[] = []) {
  const on = (name: PermissionSwitch) => switchedOn(name, ...layers, workFolder)
  if (allowsAll(...layers, workFolder)) return { parts: ['Allow all', 'no sandbox', 'nothing asks'], warn: true }
  const inPlace = items.filter((i) => i.section === 'folders' && i.enabled && i.mode === 'edit' && !i.git && !i.blocked && !i.missing).length
  const writes = `writes in work folder${inPlace ? ` + ${inPlace} folder${inPlace === 1 ? '' : 's'}` : ''}`
  const asks = [...(on('autoRead') ? [] : ['reads outside ask']), ...(on('autoFetch') ? [] : ['web pages ask'])]
  if (editsAnywhere(...layers, workFolder)) return { parts: ['Not sandboxed', `${writes}, elsewhere asks`, 'commands ask', ...asks], warn: true }
  if (!workFolder.canSandbox) return { parts: ['Not sandboxed', 'runs only with edits outside allowed'], warn: true }
  const commands = !on('autoRunCommands') ? 'commands ask' : on('autoNetworkCommands') ? 'commands run' : 'network asks'
  return { parts: ['Sandboxed', writes, commands, ...asks], warn: false }
}

/** The access summary at the top of Context, with Change… opening General at Permissions. */
function AccessSummary({ summary, change }: { summary: ReturnType<typeof accessSummary>; change: () => void }) {
  return (
    <section
      className="flex flex-wrap items-center gap-x-8 gap-y-4 rounded-lg border px-10 py-6 text-sm"
      aria-label="What agents here may do"
    >
      <span className={`min-w-0 flex-1 ${summary.warn ? 'text-amber' : 'text-muted'}`}>{summary.parts.join(' · ')}</span>
      <Button variant="ghost" size="small" aria-label="Change permissions" onClick={change}>
        Change…
      </Button>
    </section>
  )
}

/** One permission's row: its label, On/Off, where the value comes from, and a brief highlight when a chip or Change… brings it into view. */
function PermissionRow({ name, on, setHere, from, disabled, reveal, choose }: {
  name: PermissionSwitch
  on: boolean
  setHere: boolean
  from: string
  disabled: boolean
  reveal: boolean
  choose: (on: boolean) => void
}) {
  const { label, amberWhileOn } = PERMISSIONS[name]
  const ref = useRef<HTMLDivElement>(null)
  const [lit, setLit] = useState(false)
  if (reveal && !lit) setLit(true)
  useEffect(() => {
    if (!reveal) return
    showPermission(null)
    ref.current?.scrollIntoView?.({ block: 'center' })
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
  }, [reveal])
  useEffect(() => {
    if (!lit) return
    const timer = setTimeout(() => setLit(false), 1600)
    return () => clearTimeout(timer)
  }, [lit])
  return (
    <div
      ref={ref}
      data-permission={name}
      data-lit={lit || undefined}
      className={`flex flex-wrap items-center justify-between gap-x-8 gap-y-6 rounded-lg border px-10 py-8 transition-[background-color,border-color] duration-500 motion-reduce:transition-none data-lit:border-accent data-lit:bg-accent/10 ${name === 'allowAll' && on ? 'border-l-3 border-l-amber' : ''}`}
    >
      <span className={`flex min-w-0 flex-1 flex-col gap-2 ${amberWhileOn && on ? 'text-amber' : ''}`}>
        <span>{label}</span>
        {setHere ? (
          <span className={`${PILL} w-fit`}>Set here</span>
        ) : (
          from !== 'Settings' && <span className="text-xs text-muted">From {from}</span>
        )}
      </span>
      <Select
        label={label}
        value={on ? 'on' : 'off'}
        disabled={disabled}
        options={[
          { value: 'on', label: 'On' },
          { value: 'off', label: 'Off' },
        ]}
        onChange={(picked) => choose(picked === 'on')}
      />
      {name === 'allowAll' && on && <p className="basis-full text-sm text-amber">{ALLOW_ALL_ON}</p>}
    </div>
  )
}

/** The chat's permission switches, first in the General tab: On or Off each. Picking what the chat would get anyway clears its
 * own setting, so the row follows the space or Settings again. */
export function Permissions({ chat, above, workFolder, disabled, send }: {
  chat: ChatView
  above: ChatView[]
  workFolder: WorkFolder
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  const revealing = usePermissionShown()
  const inherited = (name: PermissionSwitch) => switchedOn(name, ...above, workFolder)
  const isOn = (name: PermissionSwitch) => switchedOn(name, chat, ...above, workFolder)
  const allowAll = isOn('allowAll')
  const space = chat.worker ? above.at(-1)?.name : undefined
  const set = (name: PermissionSwitch, enabled?: boolean) =>
    send({ type: 'chat.setPermission', chatId: chat.id, name, ...(enabled !== undefined && { enabled }) })
  const setHere = PERMISSION_SWITCHES.filter((name) => chat[name] !== undefined)
  const useDefaults = () => {
    const was = setHere.map((name) => [name, chat[name]!] as const)
    for (const [name] of was) set(name)
    showToast({
      message: `${was.length} permission${was.length === 1 ? '' : 's'} follow ${space ?? 'Settings'} again`,
      action: { label: 'Undo', run: () => was.forEach(([name, enabled]) => set(name, enabled)) },
    })
  }
  const first = switchesShown(allowAll)[0] ?? 'allowAll'
  const row = (name: PermissionSwitch) => {
    const on = isOn(name)
    const choose = (want: boolean) => {
      const apply = () => (want === inherited(name) ? set(name) : set(name, want))
      if (name === 'allowAll' && !on && want) return void setAllowAll(true, `in ${chat.name}`, apply)
      apply()
    }
    return (
      <PermissionRow
        key={name}
        name={name}
        on={on}
        setHere={chat[name] !== undefined}
        from={defaultSource(name, above)}
        disabled={disabled}
        reveal={revealing === name || (revealing === 'first' && name === first)}
        choose={choose}
      />
    )
  }
  return (
    <section className="flex flex-col gap-8" aria-label="Permissions">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
        <h3 className="font-semibold">Permissions</h3>
        {setHere.length > 0 && (
          <Button variant="ghost" size="small" disabled={disabled} onClick={useDefaults}>
            {space ? `Use ${space}’s for all` : 'Use Settings for all'}
          </Button>
        )}
      </div>
      <About
        title="About permissions"
        intro={PERMISSIONS_HINT}
        notes={[...PERMISSION_SWITCHES.map((name) => PERMISSIONS[name]), { label: SSH_HOSTS_LABEL, about: SSH_HOSTS_ABOUT }]}
      />
      {switchesShown(allowAll).map(row)}
      {!allowAll && (
        <MoreSwitches on={MORE_SWITCHES.filter(isOn).length} setHere={MORE_SWITCHES.filter((n) => setHere.includes(n)).length}>
          {MORE_SWITCHES.map(row)}
        </MoreSwitches>
      )}
      {allowAll ? (
        <p className="text-sm text-muted">{FOLDED_SWITCHES}</p>
      ) : (
        <SshHostsEditor
          hosts={chat.sshHosts ?? []}
          disabled={disabled}
          onChange={(hosts) => send({ type: 'chat.setSshHosts', chatId: chat.id, ...(hosts.length && { hosts }) })}
          inherited={[
            ...above.flatMap((c) => (c.sshHosts ?? []).map((entry) => ({ entry, from: `its ${CHAT_NOUN.one}` }))),
            ...sshHostsOf(workFolder).map((entry) => ({ entry, from: 'Settings' })),
          ]}
        />
      )}
      <div className="flex flex-col gap-6 pt-8" role="group" aria-label={ALLOW_ALL_GROUP}>
        <span className="label-k text-muted">{ALLOW_ALL_GROUP}</span>
        {row('allowAll')}
      </div>
    </section>
  )
}

/** General's rarely changed parts, folded until opened. */
function Advanced({ children }: { children: ReactNode }) {
  return (
    <details className="group flex flex-col">
      <summary className="flex min-h-24 w-fit cursor-pointer list-none items-center gap-6 font-semibold">
        <Chevron />
        Advanced
      </summary>
      <div className="mt-8 flex flex-col gap-18">{children}</div>
    </details>
  )
}

// Kothar's own tabs; an extension's panel is `extension:<extension>/<panel>` (extensionTabId).
type PanelTabId = string
const TAB_LABEL: Record<string, string> = { context: 'Context', general: 'General' }

/** Actions extensions add for this chat, listed in the General tab under each extension's name. */
function ExtensionCommands({ chatId, commands, names, disabled, send }: {
  chatId: string
  commands: CommandInfo[]
  // Extension id → display name; an extension missing here is headed by its id.
  names: ReadonlyMap<string, string>
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  const groups = new Map<string, CommandInfo[]>()
  for (const c of commands) groups.set(c.extension, [...(groups.get(c.extension) ?? []), c])
  return [...groups].map(([extension, list]) => {
    const name = names.get(extension) ?? extension
    return (
      <section key={extension} className="flex flex-col gap-8" aria-label={name}>
        <h3 className="font-semibold">{name}</h3>
        <div className="flex flex-wrap gap-6">
          {list.map((c) => {
            const button = (
              <Button
                key={c.id}
                size="small"
                disabled={disabled}
                onClick={() => send({ type: 'extension.command', chatId, extension, command: c.id })}
              >
                {c.label}
              </Button>
            )
            return c.hint ? (
              <Hint key={c.id} text={c.hint}>
                {button}
              </Hint>
            ) : (
              button
            )
          })}
        </div>
      </section>
    )
  })
}

/** Extensions' lines about this chat (Extension.statusLine), each after its extension's name, which opens its Settings page. */
function StatusLines({ lines, names }: { lines: StatusLineInfo[]; names: ReadonlyMap<string, string> }) {
  const open = useContext(SettingsLinkContext)
  if (!lines.length) return null
  return (
    <section className="flex flex-col gap-4" aria-label="What extensions do here">
      {lines.map((line) => {
        const name = names.get(line.extension) ?? line.extension
        const text = <span className={`wrap-anywhere ${TONES[line.tone ?? 'muted']}`}>{line.text}</span>
        return (
          <p key={line.extension} className="leading-24">
            {open ? (
              <button
                type="button"
                className="mr-6 inline-flex min-h-24 items-center align-middle font-semibold text-accent hover:underline"
                aria-label={`Open ${name} in Settings`}
                onClick={() => open(`extension:${line.extension}`)}
              >
                {name}
              </button>
            ) : (
              <span className="mr-6 font-semibold">{name}</span>
            )}
            {line.hint ? <Hint text={line.hint}>{text}</Hint> : text}
          </p>
        )
      })}
    </section>
  )
}

function WorkFolderRow({ chatId, path, disabled, send, errors }: {
  chatId: string
  path: string
  disabled: boolean
  send: (m: ClientMessage) => void
  errors?: TerminalErrors
}) {
  return (
    <section className="flex flex-col gap-4" aria-label="Work folder">
      <h3 className="font-semibold">Work folder</h3>
      <div className="flex items-center gap-8">
        <span className="min-w-0 flex-1 font-mono text-xs leading-[normal] wrap-anywhere text-muted">{path}</span>
        <TerminalButton chatId={chatId} path={path} what="the work folder" disabled={disabled} send={send} />
      </div>
      <TerminalError chatId={chatId} path={path} errors={errors} />
    </section>
  )
}

export const SETUP_SCRIPT_ABOUT = 'Runs in each new worker worktree before its first message, such as npm ci.'

// A space's setup script for its workers' own worktrees, saved when the field loses focus.
function SetupScriptRow({ chatId, script, disabled, send }: {
  chatId: string
  script: string
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  const [draft, setDraft] = useState(script)
  const [saved, setSaved] = useState(script)
  if (saved !== script) {
    setSaved(script)
    setDraft(script)
  }
  return (
    <section className="flex flex-col gap-4" aria-label="Worker setup script">
      <h3 className="font-semibold">Worker setup script</h3>
      <span className="text-xs text-muted">{SETUP_SCRIPT_ABOUT}</span>
      <textarea
        className="block w-full resize-y px-8 py-6 font-mono text-xs leading-[1.5] focus:border-accent disabled:text-muted"
        aria-label="Worker setup script"
        placeholder="npm ci"
        rows={Math.min(8, Math.max(2, draft.split('\n').length))}
        spellCheck={false}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== script) send({ type: 'chat.setSetupScript', chatId, ...(draft.trim() && { script: draft }) })
        }}
      />
    </section>
  )
}

/** Why a folder stays read only, and what would let agents write, as its Mode row says it. */
export const blockedText = (why: string) =>
  `Read only: ${why}. ${why.startsWith('holds ') ? 'Attach a project folder inside it instead' : 'Move the project out'} to let agents write.`

/** Whether a panel's view already opens with a heading of this name, so the body doesn't show it twice. */
export function opensWith(view: ExtensionView | undefined, title: string): boolean {
  let first: ExtensionView | undefined = view
  while (first && (first.type === 'stack' || first.type === 'row')) first = first.children[0]
  const text = first?.type === 'heading' ? first.text : first?.type === 'section' ? first.title : undefined
  return text !== undefined && text.trim().toLowerCase() === title.trim().toLowerCase()
}

/** A tab's how-it-works notes, folded under one quiet line until asked for. */
function About({ intro, notes, title = 'How this works' }: {
  intro: string
  notes: readonly { label: string; about: string }[]
  title?: string
}) {
  return (
    <details className="group text-sm text-muted">
      <summary className="flex min-h-24 w-fit cursor-pointer list-none items-center gap-6 text-faint transition-colors hover:text-muted">
        <Chevron />
        {title}
      </summary>
      <div className="mt-6 flex flex-col gap-6">
        <p>{intro}</p>
        {notes.map((n) => (
          <p key={n.label}>
            <span className="text-text">{n.label}:</span> {n.about}
          </p>
        ))}
      </div>
    </details>
  )
}

export type ContextPanelProps = {
  chatId: string
  items?: ContextItem[]
  // The items are the last chat's, shown until this chat's arrive (state.ts follow).
  itemsStale?: boolean
  chats: ChatView[]
  workFolder: WorkFolder
  readOnly: boolean
  connected: boolean
  send: (m: ClientMessage) => void
  hide?: () => void
  extensionUi?: State['extensionUi']
  // Installed extensions, for the names over their commands.
  extensions?: ExtensionInfo[]
  panelViews?: State['panelViews']
  terminalErrors?: TerminalErrors
  /** The desktop app's pickers (`window.kothar`); a browser tab has none and types paths instead. */
  pickers?: Pickers
  setups?: Setup[]
  // Opens Settings → Setups.
  openSetups?: () => void
}

export function ContextPanel(props: ContextPanelProps) {
  const { chatId, chats, hide } = props
  const chat = chats.find((c) => c.id === chatId)
  const tab = usePanelTab()
  const extensionUi = props.extensionUi?.chatId === chatId ? props.extensionUi : undefined
  const panels = extensionUi?.panels ?? []
  // The icons that sit on this side (panel-sides.ts): General first and fixed, then the rest as the user arranged them.
  const items = sideItems(panels, !!chat)
  const arranged = arrange(items, useSides())
  const keys = useBindings()
  const here = arranged.right.filter((i) => i.kind === 'tab').map((i) => i.id)
  const known = tab === 'general' || here.includes(tab)
  // A tab moved to the left sidebar (or gone) leaves this one on its first tab.
  const shown: PanelTabId = known && chat ? tab : chat ? (here.includes('context') ? 'context' : 'general') : 'context'
  const width = usePanelWidth('context')
  const drop = usePanelDrop(props, shown)
  // Icons hidden in Settings → Appearance leave the row (icon-visibility.ts); the open tab stays.
  const choices = useIconChoices()
  const movable = useRowItems(items)
  const tabs: TabEntry[] = rowEntries(
    [...(chat ? [{ id: 'general', label: TAB_LABEL.general!, icon: 'sliders' }] : []), ...sideEntries(arranged.right, panels, keys)],
    shown,
    choices,
  )
  return (
    <aside className="relative flex shrink-0 flex-col border-l bg-panel" style={{ width }} aria-label="Context" {...drop.handlers}>
      <ResizeHandle panel="context" />
      {drop.overlay}
      <header className="flex h-44 shrink-0 items-center justify-between gap-8 border-b pr-12 pl-20">
        <PanelTabs
          tabs={tabs}
          active={shown}
          choose={(id) => chooseSideTab('right', id)}
          side="right"
          move={(id, side, index) => movePanel(movable, id, side, index)}
          hide={(id) => showIcon(id, false)}
        />
        {hide && <PanelToggle side="right" label="Right sidebar" noun="right sidebar" open toggle={hide} action="toggleContextPanel" />}
      </header>
      <PanelBody {...props} tab={shown} outsideDrop={drop} />
    </aside>
  )
}

/**
 * Folders and files dropped on a sidebar showing Context are added to it: `handlers` go on the drop area, and `overlay`
 * (the dashed "Drop to add" box) inside it, which must be positioned.
 */
function usePanelDrop(props: ContextPanelProps, shown: string) {
  const { chatId, chats, readOnly, connected, send, pickers } = props
  const chat = chats.find((c) => c.id === chatId)
  const canAdd = shown === 'context' && !readOnly && connected && !chat?.extension
  const [failed, setFailed] = useState<{ chatId: string; list: DropFailure[] }>()
  const showing = useRef(false)
  useEffect(() => {
    showing.current = canAdd
  })
  const addAll = (dropped: ReturnType<typeof droppedPaths>) => {
    setFailed(undefined)
    for (const section of ['folders', 'files'] as const) {
      for (const path of dropped[section]) {
        ask(send, { type: 'context.add', chatId, section, path }, (error) => {
          if (!error) return
          const failure = { path, error }
          if (!showing.current) return showToast({ message: dropFailureText(failure), kind: 'error' })
          setFailed((was) => ({ chatId, list: [...(was?.chatId === chatId ? was.list : []), failure] }))
        })
      }
    }
  }
  const drop = useDropPaths(canAdd ? addAll : undefined, pickers)
  const failures = failed?.chatId === chatId ? failed.list : []
  const dismiss = (path: string) => setFailed((was) => was && { ...was, list: was.list.filter((f) => f.path !== path) })
  const overlay = (
    <AnimatePresence>
      {drop.over && (
        <m.div
          key="drop"
          className="pointer-events-none absolute inset-8 z-10 grid place-items-center rounded-lg border-2 border-dashed border-accent bg-bg/85 px-12 text-center text-body text-muted"
          {...MOTION.fade}
        >
          Drop to add folders and files
        </m.div>
      )}
    </AnimatePresence>
  )
  return { handlers: drop.handlers, overlay, failures, dismiss }
}

/**
 * An extension's section of the Context tab (ExtensionPanel placement 'context'), such as Pinned: its view, fetched
 * when the Context tab shows it and drawn again as the extension refreshes, with its actions sent as a tab's are.
 */
function ContextExtensionSection({ chatId, panel, view, connected, send, hide }: {
  chatId: string
  panel: ExtensionTab
  view: NonNullable<ContextPanelProps['panelViews']>[string] | undefined
  connected: boolean
  send: (m: ClientMessage) => void
  hide?: () => void
}) {
  const { extension, id } = panel
  useEffect(() => {
    if (connected) send({ type: 'extension.panel.get', chatId, extension, panel: id })
  }, [chatId, connected, extension, id, send])
  return (
    <div className="flex flex-col pr-12" aria-label={panel.title} role="region" {...whileStale(view?.stale)}>
      <ExtensionViewer
        extension={extension}
        view={view?.view}
        error={view?.error}
        name={panel.title}
        retry={() => send({ type: 'extension.panel.get', chatId, extension, panel: id })}
        act={(action) => send({ type: 'extension.panel.action', chatId, extension, panel: id, action })}
        set={(key, value) => send({ type: 'extension.space.set', chatId, extension, key, value })}
        reveal={(path) => send({ type: 'reveal', path })}
        showMessage={(entry) => {
          revealLater({ chatId, entry })
          hide?.()
        }}
      />
    </div>
  )
}

type DropFailure = { path: string; error: string }
const dropFailureText = ({ path, error }: DropFailure) => `Couldn't add ${folderName(path)}. ${error}`

/** A dropped folder or file the chat couldn't take, kept in view until dismissed or the next drop. */
function DropFailed({ failure, dismiss }: { failure: DropFailure; dismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => ref.current?.scrollIntoView?.({ block: 'nearest' }), [])
  return (
    <div ref={ref} role="alert" className="flex items-start gap-6 pr-12">
      <div className="min-w-0 flex-1 wrap-anywhere">
        <ErrorText>{dropFailureText(failure)}</ErrorText>
      </div>
      <Button variant="ghost" size="icon" aria-label={`Dismiss the error about ${folderName(failure.path)}`} onClick={dismiss}>
        ×
      </Button>
    </div>
  )
}

/**
 * A sidebar tab's body: General's switches, Context's items, or an extension's panel, headed by the tab's name. The
 * right sidebar shows one, and so does the left when the user moved a tab there (panel-sides.ts). Folders and files
 * dropped on Context's body are added.
 */
export function PanelBody(props: ContextPanelProps & { tab: string; outsideDrop?: ReturnType<typeof usePanelDrop> }) {
  const { chatId, items, chats, workFolder, readOnly, connected, send, hide, pickers, tab: shown } = props
  const settled = useSettled(items !== undefined)
  const locked = readOnly || !connected
  const sourceOf = (item: ContextItem) =>
    item.from === GLOBAL_CONTEXT ? GLOBAL_SOURCE : (chats.find((c) => c.id === item.from)?.name ?? item.from)
  const chat = chats.find((c) => c.id === chatId)
  // A worker follows its space's switches unless it has its own.
  const above = chat ? lineOf(chats, chat).slice(1) : []
  // The space's work folder, once its first message has picked one.
  const workDir = chat && !chat.extension ? (above.at(-1) ?? chat).workDir : undefined
  const sections: readonly ContextSection[] = chat?.extension ? ['agents'] : CONTEXT_SECTIONS
  const intro = chat?.extension ? `${chat.name} keeps no folders, files or AGENTS.md of its own.` : CHAT_INTRO
  const extensionUi = props.extensionUi?.chatId === chatId ? props.extensionUi : undefined
  // A popup panel opens over the chat instead (extension-popups.tsx).
  const extensionTabs: ExtensionTab[] = chat ? (extensionUi?.panels ?? []).filter((p) => p.placement !== 'popup' && p.placement !== 'context' && p.tab !== false) : []
  const contextSections = chat ? (extensionUi?.panels ?? []).filter((p) => p.placement === 'context') : []
  const extensionNames = useMemo(() => new Map((props.extensions ?? []).map((e) => [e.id, e.name])), [props.extensions])
  const extensionTab = extensionTabs.find((p) => extensionTabId(p.extension, p.id) === shown)
  const panelView = extensionTab && props.panelViews?.[panelKey(chatId, extensionTab.extension, extensionTab.id)]
  const panelTitle = extensionTab?.title ?? TAB_LABEL[shown] ?? ''
  const tabView = useMemo(() => withoutTabHeading(panelView?.view, panelTitle), [panelView?.view, panelTitle])
  // By the tab's names, not the tab object, which is new on every render.
  const tabExtension = extensionTab?.extension
  const tabPanel = extensionTab?.id
  useEffect(() => {
    if (connected && tabExtension && tabPanel) send({ type: 'extension.panel.get', chatId, extension: tabExtension, panel: tabPanel })
  }, [chatId, connected, tabExtension, tabPanel, send])
  // The right sidebar takes drops on all of it (outsideDrop); the left, on the tab's body.
  const ownDrop = usePanelDrop(props, props.outsideDrop ? '' : shown)
  const { failures, dismiss } = props.outsideDrop ?? ownDrop
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" {...ownDrop.handlers}>
      {ownDrop.overlay}
      <div
        className={`flex min-w-0 flex-1 scroll-inset flex-col gap-18 overflow-x-hidden overflow-y-auto py-12 ${props.outsideDrop ? 'pl-20' : 'pl-12'}`}
        role="tabpanel"
        aria-label={panelTitle}
        {...whileStale(extensionTab ? panelView?.stale || extensionUi?.stale : props.itemsStale || extensionUi?.stale)}
      >
        {!opensWith(extensionTab ? tabView : undefined, panelTitle) && <PanelHeading title={panelTitle} />}
        {shown === 'context' && chat && (
          <AccessSummary
            summary={accessSummary([chat, ...above], workFolder, items)}
            change={() => {
              showPanelTab('general')
              showPermission('first')
            }}
          />
        )}
        {shown === 'context' && (
          <About intro={`${intro} Edits apply from the next message.`} notes={sections.map((s) => SECTIONS[s])} />
        )}
        {shown === 'context' &&
          failures.map((failure) => <DropFailed key={failure.path} failure={failure} dismiss={() => dismiss(failure.path)} />)}
        {shown === 'context' &&
          sections.map((section) => {
            const listed = items?.filter((item) => item.section === section) ?? []
            const names = distinctNames(listed.map((item) => item.path))
            return (
              <Fragment key={section}>
              <section className="flex flex-col" aria-label={SECTIONS[section].label}>
                <SectionHeading label={SECTIONS[section].label} missing={listed.filter((i) => i.missing).length} />
                <AnimatePresence initial={false}>
                  {listed.map((item) => (
                    <m.div key={item.path} {...MOTION.collapse} initial={settled.current && MOTION.collapse.initial}>
                      {section === 'agents' ? (
                        <AgentsCard item={item} chatId={chatId} source={sourceOf(item)} readOnly={locked} send={send} worker={chat?.worker} />
                      ) : (
                        <PathCard
                          item={item}
                          chatId={chatId}
                          source={sourceOf(item)}
                          readOnly={locked}
                          send={send}
                          worktree={chats.find((c) => c.id === item.from)?.worktrees?.[item.path]}
                          terminalErrors={props.terminalErrors}
                          connected={connected}
                          place={listed.filter((i) => i.from === chatId).indexOf(item)}
                          name={names.get(item.path)}
                        />
                      )}
                    </m.div>
                  ))}
                </AnimatePresence>
                {items && !listed.length && <p className="mb-8 text-sm text-faint">{EMPTY_SECTION[section]}</p>}
                {section !== 'agents' && (
                  <AddPath section={section} chatId={chatId} disabled={locked} send={send} pickers={pickers} />
                )}
              </section>
              {/* Extensions' Context sections (ExtensionPanel placement 'context'), such as Pinned, right after AGENTS.md. */}
              {section === 'agents' &&
                contextSections.map((panel) => (
                  <ContextExtensionSection
                    key={extensionTabId(panel.extension, panel.id)}
                    chatId={chatId}
                    panel={panel}
                    view={props.panelViews?.[panelKey(chatId, panel.extension, panel.id)]}
                    connected={connected}
                    send={send}
                    hide={hide}
                  />
                ))}
              </Fragment>
            )
          })}
        {shown === 'general' && chat && (
          <Permissions chat={chat} above={above} workFolder={workFolder} disabled={locked} send={send} />
        )}
        {shown === 'general' && chat && !chat.worker && (
          <SetupPicker chat={chat} setups={props.setups ?? []} disabled={locked} send={send} openSetups={props.openSetups} />
        )}
        {shown === 'general' && chat && <ViewPickers chatId={chatId} />}
        {shown === 'general' && chat && <StatusLines lines={extensionUi?.statusLines ?? []} names={extensionNames} />}
        {shown === 'general' && chat && (workDir || (!chat.parentId && !chat.extension)) && (
          <Advanced>
            {workDir && (
              <WorkFolderRow chatId={chatId} path={workDir} disabled={!connected} send={send} errors={props.terminalErrors} />
            )}
            {!chat.parentId && !chat.extension && (
              <SetupScriptRow chatId={chatId} script={chat.setupScript ?? ''} disabled={locked} send={send} />
            )}
          </Advanced>
        )}
        {shown === 'general' && chat && (
          <ExtensionCommands
            chatId={chatId}
            commands={extensionUi?.commands ?? []}
            names={extensionNames}
            disabled={locked}
            send={send}
          />
        )}
        {extensionTab && (
          <ExtensionViewer
            extension={extensionTab.extension}
            view={tabView}
            error={panelView?.error}
            name={panelTitle}
            retry={() => send({ type: 'extension.panel.get', chatId, extension: extensionTab.extension, panel: extensionTab.id })}
            act={(action) => send({ type: 'extension.panel.action', chatId, extension: extensionTab.extension, panel: extensionTab.id, action })}
            set={(key, value) => send({ type: 'extension.space.set', chatId, extension: extensionTab.extension, key, value })}
            reveal={(path) => send({ type: 'reveal', path })}
          showMessage={(entry) => {
              revealLater({ chatId, entry })
              hide?.()
            }}
          />
        )}
      </div>
    </div>
  )
}

