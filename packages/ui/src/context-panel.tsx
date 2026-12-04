import { useContext, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { DropdownMenu } from 'radix-ui'
import {
  allowsAll,
  ASK_FIRST_COMMANDS,
  editsAnywhere,
  FOLDER_MODES,
  GLOBAL_CONTEXT,
  GIT_MODES,
  PERMISSION_SWITCHES,
  switchedOn,
  type ClientMessage,
  type CommandInfo,
  type StatusLineInfo,
  type ContextItem,
  type ContextSection,
  type ToolCost,
  type ExtensionInfo,
  type FolderInstruction,
  type FolderMode,
  type GitMode,
  type PanelTab as ExtensionTab,
  type PermissionSwitch,
  type PermissionSwitches,
  type WorkFolder,
  type Worktree,
} from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, confirm, ErrorText, Hint, MOTION, PanelToggle, Select, showToast, Switch, useSettled } from './controls.tsx'
import { ask, clearAgentsDraft, keepAgentsDraft, loadAgentsDraft, saveAgents } from './context-saves.ts'
import type { ExtensionView } from '@kothar/extension-api'
import { CopyRow } from './folder-copies.tsx'
import { usePathsShown } from './paths.ts'
import { ResizeHandle, usePanelWidth } from './panel-width.tsx'
import { PanelHeading, withoutTabHeading, type TabEntry } from './panel-tabs.tsx'
import { SidebarTabBar, useNavStyle, useTabBarShown } from './sidebar-nav.tsx'
import { revealLater } from './search.tsx'
import { ExtensionViewer, SettingsLinkContext, TONES, whileStale } from './extension-view.tsx'
import { chooseSideTab, extensionTabId, usePanelTab } from './panel-tab.ts'
import { arrange, movePanel, sideItems, useSides } from './panel-sides.ts'
import { rowEntries, showIcon, useIconChoices, useRowItems } from './icon-visibility.ts'
import { ESTIMATE_HINT, Tokens, useToolCost } from './settings/tool-cost.tsx'
import { ANCHORS } from './settings/search.ts'
import { sideEntries } from './extension-popups.tsx'
import { useBindings } from './shortcuts.ts'
import { showTokenCounts, useTokenCountsShown } from './token-counts.ts'
import { folderName, lineOf, panelKey, terminalKey, type ChatView, type State } from './state.ts'

export const SECTIONS: Record<ContextSection, { label: string; inherited: string }> = {
  agents: {
    label: 'AGENTS.md',
    inherited: 'The global AGENTS.md, and for a subagent, its parent’s',
  },
  folders: {
    label: 'Folders',
    inherited: `The folders of the ${CHAT_NOUN.many} above, with their AGENTS.md, CLAUDE.md and GEMINI.md`,
  },
  files: {
    label: 'Files',
    inherited: `The files of the ${CHAT_NOUN.many} above`,
  },
}
export const PERMISSIONS: Record<PermissionSwitch, { label: string; about: string; amberWhileOn?: true }> = {
  allowAll: {
    label: 'Allow all',
    about:
      'On: no sandbox, and every request is approved without asking, logins and keys included, and so are merging or ' +
      'discarding a subagent’s changes and an agent’s forget. Only folders set to Read only stay read only. The other ' +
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
  autoMcp: {
    label: 'Use MCP tools without asking',
    about:
      'Agents use the tools of the MCP servers turned on in the space without asking you first. They run on their own ' +
      'servers, outside the sandbox. Kothar’s own tools never ask.',
  },
  autoReadInSpace: {
    label: 'Read in the space without asking',
    about:
      'Agents read and search files in the space without asking you first: its work folder, its checkouts and the ' +
      'folders in its Context. Reads outside it ask, as do paths that lead out through .. or a symlink. Logins, keys ' +
      'and .env files still ask. Only matters while Read anywhere without asking is off.',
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
// What Allow all does, shown under it while it's on.
export const ALLOW_ALL_ON = 'No sandbox, and every request is approved without asking, logins and keys included.'

/** Turns Allow all on only once the user says yes in a danger confirm; turning it off never asks. */
export async function setAllowAll(enabled: boolean, scope: string, apply: (enabled: boolean) => void) {
  const body =
    'Agents run without the sandbox, and every request is approved without asking: logins and keys, merging or ' +
    'discarding a subagent’s changes, and forget. Only folders set to Read only stay read only.'
  if (enabled && !(await confirm({ text: `Allow everything ${scope}?`, body, ok: 'Allow all', danger: true }))) return
  apply(enabled)
}

export const FOLDED_SWITCHES = `The other ${PERMISSION_SWITCHES.length - 1} switches and the allowed SSH hosts are kept, but not used while Allow all is on.`
/** What the Context tab says under Folders before any is added. */
export const NO_PATHS = 'No folders or files yet. Agents read what you add here.'
/** What an empty AGENTS.md says: the global one, and a space's own. */
export const AGENTS_EMPTY = {
  global: 'Empty. Instructions here go to every agent, in every space.',
  own: 'Empty. Instructions here go to every agent in this space.',
  worker: 'Empty. Instructions here go to this subagent only.',
}
const GLOBAL_SOURCE = 'Global'
/** The global AGENTS.md: what you tell every agent. Edited only in Settings → Agents → About you. */
export const ABOUT_YOU = 'About you'
/** The Context tab's first section: the instructions the user wrote or linked. */
export const YOUR_INSTRUCTIONS = 'Your instructions'
/** What a chat's own items are labelled: a space's are the space's, a subagent's its own. */
export const OWN_SOURCE = { space: 'This space', subagent: 'This subagent' }
const LINKED_HINT = 'Linked from another app by Import from your setup. Every chat gets it, read fresh each message; Kothar never changes it, so edit it where it lives'
/** Which instruction cards the user opened, kept across remounts. They start closed, showing a preview. */
const OPEN_KEY = 'kothar.contextOpen'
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
// Where agents edit a git folder (Settings → General → Where agents edit, and each folder's own pick).
export const GIT_MODE_UI: Record<GitMode, { label: string; about: string }> = {
  folder: {
    label: 'In the folder',
    about:
      'Agents edit and commit in this folder itself, on the branch it has checked out, as Claude Code does. ' +
      'Subagents share it, so there’s nothing of theirs to review or merge: their changes are in the folder.',
  },
  worktree: {
    label: 'On a separate branch',
    about:
      'Kothar checks this folder out in the work folder on a branch of its own (a git worktree), and agents work ' +
      'there. Your folder isn’t touched until you merge. Subagents can each get their own branch, reviewed before ' +
      'it’s merged.',
  },
}
const GIT_MODE_HINT = 'A pick here is for this chat and the subagents it starts. From the chat’s next message.'
export const EDIT_IN_PLACE_WARNING = 'No git here, so edits can’t be undone.'
const FOLDER_MODE_HINT ='A pick here is for this chat and the subagents it starts. From the chat’s next message.'
const PREVIEW = 'scroll-inset scroll-inset-tight max-h-160 overflow-auto rounded border bg-bg px-8 py-6 font-mono text-xs whitespace-pre-wrap text-muted'

type ItemProps = {
  item: ContextItem
  chatId: string
  source: string
  /** What the chat's own items are labelled: This space, or This subagent. */
  ownLabel: string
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
  return error ? <p className="text-xs leading-[1.45] wrap-break-word text-red">{error}</p> : null
}

/** Where a card's item comes from, in the words every card uses. */
const sourceWords = (item: ContextItem, chatId: string, source: string, own: string) =>
  item.from === chatId ? own : item.linked ? linkedName(item.path) : item.from === GLOBAL_CONTEXT ? GLOBAL_SOURCE : `From ${source}`

/**
 * An instruction card's title: a linked file's path, the chat's own AGENTS.md as "Instructions for <space>" (a
 * subagent's, "Instructions for this subagent"), or one from a chat above as "From <its name>".
 */
export const instructionsTitle = (item: ContextItem, chatId: string, source: string, chatName: string, subagent: boolean) =>
  item.linked
    ? linkedName(item.path)
    : item.from === GLOBAL_CONTEXT
      ? ABOUT_YOU
      : item.from === chatId
        ? subagent ? 'Instructions for this subagent' : `Instructions for ${chatName}`
        : `From ${source}`

/** A card's two-line preview: its text as prose, without Markdown's heading marks and bullets. */
export const previewOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/, '').trim())
    .filter(Boolean)
    .join(' ')

const openKeys = (): string[] => {
  try {
    const keys = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')
    return Array.isArray(keys) ? keys : []
  } catch {
    return []
  }
}

/** Whether a card or row is open, by its path; closed until the user opens it, and kept across remounts. */
export function useOpen(key: string) {
  const [open, setOpen] = useState(() => openKeys().includes(key))
  const toggle = () => {
    const others = openKeys().filter((k) => k !== key)
    localStorage.setItem(OPEN_KEY, JSON.stringify(open ? others : [...others, key]))
    setOpen(!open)
  }
  return { open, toggle }
}

/** A linked instruction file's card title: its home-relative path, such as ~/.claude/CLAUDE.md. */
const linkedName = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, '~')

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

/**
 * One of Your instructions: the chat's own AGENTS.md, one from a chat above, or a file linked from another app (quieter,
 * its path as its title). Closed, it shows its first two lines as prose; clicking anywhere on it opens the editor,
 * which stays mono as an editing box. Only the switch turns it on or off.
 */
function InstructionCard({ item, chatId, title, source, readOnly, send, worker }: {
  item: ContextItem
  chatId: string
  title: string
  // Whose it is, for the editor's name: the space's or the chat's above.
  source: string
  readOnly: boolean
  send: (m: ClientMessage) => void
  worker?: boolean
}) {
  const { open, toggle } = useOpen(item.path)
  const paths = usePathsShown()
  const own = item.from === chatId
  const linked = !!item.linked
  const writable = own && !readOnly
  const { text, edit, save, theirs, keepMine, useTheirs } = useAgentsAutosave({ item, writable, send })
  const dim = item.enabled ? '' : 'opacity-55'
  const preview = previewOf(text)
  const empty = own ? AGENTS_EMPTY[worker ? 'worker' : 'own'] : 'Empty'
  return (
    <div
      className={`relative flex flex-col gap-4 rounded-lg border p-12 ${linked ? '' : item.enabled ? 'bg-bg shadow-raised' : ''}`}
      data-instruction-card={linked ? 'linked' : own ? 'own' : 'inherited'}
    >
      <div className="flex min-w-0 items-start gap-8">
        <Hint text={linked && LINKED_HINT} align="start">
          {/* The card's one button: its click area stretches over the whole card, under the switch and the editor. */}
          <button
            type="button"
            className={`flex min-h-20 min-w-[min(16ch,100%)] flex-1 items-start text-left text-ui font-medium after:absolute after:inset-0 after:rounded-lg ${dim}`}
            aria-expanded={open}
            aria-label={`${open ? 'Close' : 'Open'} ${title}`}
            onClick={toggle}
          >
            {linked ? (
              <span className="min-w-0 truncate font-mono text-sm leading-[1.45]">{title}</span>
            ) : (
              <span className="min-w-0 wrap-break-word [text-wrap:pretty]" data-card-title>{title}</span>
            )}
          </button>
        </Hint>
        <span className="flex min-w-0 shrink items-center justify-end gap-8 self-center">
          {item.missing && <span className={`${NOT_FOUND} ml-0 truncate`}>Not found</span>}
          {item.tokens !== undefined && item.tokens > 0 && !item.missing && <Tokens tokens={item.tokens} tone="muted" className={`relative ${dim}`} />}
          <Switch
            size="small"
            label={`Use ${title}`}
            checked={item.enabled}
            disabled={readOnly}
            onChange={(enabled) => send({ type: 'context.set', chatId, path: item.path, enabled })}
          />
        </span>
      </div>
      {!open && (
        <p className={`line-clamp-2 text-sm ${preview ? 'text-muted' : 'text-faint'} ${dim}`} data-preview>
          {preview || empty}
        </p>
      )}
      <CardBody collapsed={!open} className="relative gap-8 pt-4">
        {paths.context && !linked && <span className="font-mono text-xs leading-[1.45] break-all text-faint">{item.path}</span>}
        <textarea
          className={`resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent read-only:bg-transparent read-only:text-muted ${dim}`}
          value={text}
          // As tall as its text, up to 16 lines; past that it scrolls, and it can be dragged taller.
          rows={Math.min(16, Math.max(own ? 4 : 2, text.split('\n').length + 1))}
          spellCheck={false}
          readOnly={!writable}
          aria-label={linked ? linkedName(item.path) : `AGENTS.md of ${source}`}
          placeholder={empty}
          onChange={(e) => edit(e.target.value)}
        />
        {writable && <SaveStatus save={save} theirs={theirs} keepMine={keepMine} useTheirs={useTheirs} />}
        {linked && (
          <span className="flex items-center justify-end">
            <Button size="small" variant="ghost" disabled={readOnly} onClick={() => send({ type: 'instructions.unlink', path: item.path })}>
              Unlink
            </Button>
          </span>
        )}
      </CardBody>
    </div>
  )
}

/** What Settings → Agents says when it hasn't the global AGENTS.md yet: a chat's Context brings it. */
export const ABOUT_YOU_WAITING = 'Open a chat to edit it here.'

/**
 * Settings → Agents → About you: the global AGENTS.md, the one place it's edited (the Context tab only counts it), saved
 * as it's typed with the same Keep mine / Use theirs when it changes underneath. item: the global AGENTS.md, from a
 * chat's Context; none yet says how to get it.
 */
export function AboutYouEditor({ item, disabled, send }: { item?: ContextItem; disabled: boolean; send: (m: ClientMessage) => void }) {
  if (!item) return <p className="py-8 text-sm text-faint">{ABOUT_YOU_WAITING}</p>
  return <AboutYouText key={item.path} item={item} disabled={disabled} send={send} />
}

function AboutYouText({ item, disabled, send }: { item: ContextItem; disabled: boolean; send: (m: ClientMessage) => void }) {
  const { text, edit, save, theirs, keepMine, useTheirs } = useAgentsAutosave({ item, writable: !disabled, send })
  return (
    <div className="flex flex-col gap-6 py-8">
      <textarea
        className="min-h-128 resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent read-only:text-muted"
        value={text}
        rows={8}
        spellCheck={false}
        readOnly={disabled}
        aria-label={ABOUT_YOU}
        placeholder={AGENTS_EMPTY.global}
        onChange={(e) => edit(e.target.value)}
      />
      <span className="flex items-center gap-8">
        <span className="min-w-0 flex-1">
          <SaveStatus save={save} theirs={theirs} keepMine={keepMine} useTheirs={useTheirs} />
        </span>
        {!!item.tokens && <Tokens tokens={item.tokens} unit />}
      </span>
    </div>
  )
}

/** The global AGENTS.md among a chat's context items, for Settings → Agents → About you. */
export const aboutYouOf = (items: readonly ContextItem[] | undefined) =>
  items?.find((item) => item.section === 'agents' && item.from === GLOBAL_CONTEXT && !item.linked)

/** The width of a row's ≈count, the same on every row so the counts line up, whether loaded or not. */
const COUNT_SLOT = 'flex w-44 shrink-0 justify-end'

/**
 * One of the Context tab's sections (Your instructions, Folders): its name, which wraps at word boundaries and is never
 * cut, and what its items that are on add to every message, in a fixed slot at the end. Sections sit 20 px apart; what
 * they hold, 8.
 */
function PanelSection({ id, title, tokens, tokensHint, missing = 0, children }: {
  id: string
  title: string
  tokens?: number
  tokensHint?: string
  // How many of its items are gone from disk, said beside its name.
  missing?: number
  children: ReactNode
}) {
  const tokensShown = useTokenCountsShown()
  return (
    <section className="flex min-w-0 flex-col gap-8" aria-label={title} data-context-section={id}>
      <div className="flex min-h-20 items-center gap-8 pr-12">
        <h3 className="min-w-[min(16ch,100%)] flex-1 text-ui font-semibold wrap-break-word" data-section-title>
          {title}
          {missing > 0 && <span className="font-normal text-amber"> · {missing} not found</span>}
        </h3>
        {tokensShown && (
          <span className={COUNT_SLOT}>
            {tokens !== undefined && (
              <Tokens tokens={tokens} tone="muted" hint={tokensHint ?? `What the items that are on add to every message. ${ESTIMATE_HINT}`} />
            )}
          </span>
        )}
      </div>
      {children}
    </section>
  )
}

/** An MCP server whose tools add this much to every message gets a line of its own, in amber. */
export const HEAVY_TOOLS = 5000
export const TOOLS_HINT =
  'The descriptions of the tools agents can call: Kothar’s own, its extensions’ and MCP servers’. Not counted: the ' +
  'engine’s own built-in tools, whose text Kothar never sees.'
export const RULES_HINT = 'Kothar’s own instructions and its extensions’, sent with every message. Read-only.'
const HEAVY_HINT = 'An MCP server whose tools add a lot to every message. Turn it off for this space if it doesn’t need it.'

/**
 * What else every message starts with, from the core's count (ToolCost), each part summed directly: Kothar's rules
 * (the core's instructions and extensions' that aren't blocks, plus the blank lines joining the parts), the tools
 * (with any MCP server over HEAVY_TOOLS on its own line), About you (the global AGENTS.md, edited in Settings) and
 * blocks an extension counts in its own panel (Learned). Pinned and the user's own items have rows of their own above.
 */
export function everyMessage(cost: ToolCost, aboutYou: number, shown = 0) {
  const context = cost.sections.find((s) => s.source === 'context')
  const items = context?.items ?? []
  const sum = (list: { tokens?: number }[]) => list.reduce((total, item) => total + (item.tokens ?? 0), 0)
  const joins = Math.max(0, (context?.tokens ?? 0) - sum(items))
  // The words Kothar wraps the user's items in (a folder's heading, a file's path), as sent: what the core counts for
  // them past what their rows show (shown: the rows' and About you's ≈tokens).
  const wrapping = shown ? Math.max(0, sum(items.filter((item) => item.source === 'context')) - shown) : 0
  const rules = sum(items.filter((item) => item.source === 'core' || (item.source === 'extension' && !item.block))) + joins + wrapping
  const own = items.filter((item) => item.block?.counted === 'own')
  const blocks = [...new Set(own.map((item) => item.block!.title))].map((title) => {
    const parts = own.filter((item) => item.block!.title === title)
    return { title, from: parts[0]!.block!.from, tokens: sum(parts) }
  })
  // Tools by server: an extension's tools under their group (an MCP server's name), else under the extension's name.
  const servers = new Map<string, number>()
  for (const section of cost.sections) {
    if (section.source !== 'extension') continue
    for (const item of section.items) servers.set(item.group ?? section.label, (servers.get(item.group ?? section.label) ?? 0) + (item.tokens ?? 0))
  }
  const heavy = [...servers].filter(([, tokens]) => tokens >= HEAVY_TOOLS).map(([name, tokens]) => ({ name, tokens }))
  const allTools = sum(cost.sections.filter((s) => s.source === 'kothar' || s.source === 'extension'))
  const tools = allTools - sum(heavy)
  return { rules, tools, heavy, aboutYou, blocks, tokens: rules + allTools + aboutYou + sum(blocks) }
}

/** One quiet line of the block: its name, then its ≈tokens in the shared slot. */
function EveryLine({ name, tokens, hint, amber, children }: { name: string; tokens: number; hint?: string; amber?: boolean; children?: ReactNode }) {
  const tokensShown = useTokenCountsShown()
  return (
    <li className={`flex min-h-24 min-w-0 items-center gap-8 px-8 text-sm ${amber ? 'text-amber' : 'text-muted'}`} data-every-line={name}>
      <span className="min-w-[min(16ch,100%)] flex-1 wrap-break-word">
        <Hint text={hint} align="start">
          <span tabIndex={hint ? 0 : undefined}>{name}</span>
        </Hint>
        {children}
      </span>
      {tokensShown && (
        <span className={COUNT_SLOT}>
          <Tokens tokens={tokens} tone="muted" className={amber ? 'text-amber!' : ''} />
        </span>
      )}
    </li>
  )
}

/** The Context tab's last section: what every message starts with besides the items above. */
function EveryMessage({ parts }: { parts: ReturnType<typeof everyMessage> }) {
  const open = useContext(SettingsLinkContext)
  const link = 'relative text-accent hover:underline'
  return (
    <PanelSection
      id="every-message"
      title="Also in every message"
      tokens={parts.tokens}
      tokensHint={`What every message starts with besides the items above. ${ESTIMATE_HINT}`}
    >
      <ul className="flex flex-col pr-12" aria-label="Also in every message">
        <EveryLine name="Kothar’s rules" tokens={parts.rules} hint={RULES_HINT} />
        <EveryLine name="Tools" tokens={parts.tools} hint={TOOLS_HINT} />
        {parts.heavy.map((server) => (
          <EveryLine key={server.name} name={server.name} tokens={server.tokens} hint={HEAVY_HINT} amber />
        ))}
        {parts.aboutYou > 0 && (
          <EveryLine name={ABOUT_YOU} tokens={parts.aboutYou}>
            {open && (
              <>
                {' · '}
                {/* One unit that never splits: "Edit →" moves to the next line whole, if at all. */}
                <button type="button" className={`${link} whitespace-nowrap`} aria-label="Edit About you in Settings" onClick={() => open('agents', ANCHORS.aboutYou)}>
                  Edit →
                </button>
              </>
            )}
          </EveryLine>
        )}
        {parts.blocks.map((block) => (
          <EveryLine key={block.title} name={block.title} tokens={block.tokens}>
            <span className="text-faint"> · {block.from}</span>
          </EveryLine>
        ))}
      </ul>
      {open && (
        <button type="button" className={`${link} w-fit px-8 text-xs`} onClick={() => open('tools')}>
          Manage tools →
        </button>
      )}
    </PanelSection>
  )
}

/** Where a card sits in Your instructions: the chat's own first, then those of the chats above, then linked files. */
const rank = (item: ContextItem, chatId: string) => (item.linked ? 2 : item.from === chatId ? 0 : 1)

/** What the items that are on add to every message: each card's own count, summed. */
const tokensOf = (items: ContextItem[]) => items.reduce((sum, item) => sum + (item.enabled && !item.missing ? (item.tokens ?? 0) : 0), 0)

/**
 * A section's total, by the one rule that counts nothing twice: each item shows its own count, and a section adds them
 * up only when two or more of its items have one. With one, its row already says it.
 */
export const sectionTotal = (items: ContextItem[]) =>
  items.filter((item) => item.enabled && !item.missing && (item.tokens ?? 0) > 0).length > 1 ? tokensOf(items) : undefined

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
  const restore = { index, enabled: item.enabled, ...(item.mode && !item.gitMode && { mode: item.mode }) }
  showToast({
    message: `Removed ${folderName(item.path)}`,
    action: { label: 'Undo', run: () => send({ type: 'context.add', chatId, section, path: item.path, restore }) },
  })
}

/** A folder's chip: the names of its instruction files that are on, such as AGENTS.md, or AGENTS.md +1. */
export const instructionChip = (item: ContextItem) => {
  const on = (item.instructions ?? []).filter((file) => file.enabled && !file.sameAs && file.text.trim())
  return on.length ? `${on[0]!.name}${on.length > 1 ? ` +${on.length - 1}` : ''}` : undefined
}

/**
 * A folder or file in the Context tab: one row with its name, a chip or two (its instruction files, where it's from),
 * its ≈tokens and its switch. A click anywhere on the row opens what it holds: a folder's instruction files, where
 * agents edit it, its checkout and Open in Terminal; a file's contents. Only the switch turns it on or off. Warnings
 * (not found, editing in place) stay on the row.
 */
function PathRow({
  item,
  chatId,
  source,
  ownLabel,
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
  const { open, toggle } = useOpen(item.path)
  const paths = usePathsShown()
  const dim = item.enabled ? '' : 'opacity-55'
  const chip = folder && !item.missing ? instructionChip(item) : undefined
  // A space's own items need no source; a subagent's and inherited ones say where they're from.
  const from = !(own && ownLabel === OWN_SOURCE.space) ? sourceWords(item, chatId, source, ownLabel) : undefined
  return (
    <div className="relative flex flex-col rounded-md px-8 py-6 hover:bg-raised/50" data-path-row={item.section}>
      <div className="flex min-h-20 min-w-0 items-center gap-8">
        {/* The name and its chips share one wrapping line: the name takes the room first and wraps only between words,
            and the chips move under it when they don't fit beside it, so nothing ever draws over the name. */}
        {/* The chevron hangs in the line's 16 px indent, so chips that wrap start under the name, not the chevron. */}
        <div className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-4 pl-16 ${dim}`}>
          <button
            type="button"
            className="group -ml-16 flex max-w-[calc(100%+16px)] min-w-0 items-center gap-6 text-left text-ui after:absolute after:inset-0 after:rounded-md"
            aria-expanded={open}
            aria-label={`${open ? 'Close' : 'Open'} ${name}`}
            data-open={open || undefined}
            onClick={toggle}
          >
            <Chevron />
            <span className="min-w-0 wrap-break-word" data-row-name>
              {name}
            </span>
          </button>
          {(chip || from || item.missing) && (
            <span className="flex max-w-full min-w-0 items-center gap-6" data-row-chips>
              {chip && (
                <span className={`${PILL} min-w-0 truncate font-mono`} data-instruction-chip>
                  {chip}
                </span>
              )}
              {from && (
                <Hint text={from} whenCut>
                  <span className={`${PILL} relative min-w-0 truncate`} data-source-pill>
                    {from}
                  </span>
                </Hint>
              )}
              {item.missing && <span className={`${NOT_FOUND} ml-0`}>Not found</span>}
            </span>
          )}
        </div>
        {item.tokens !== undefined && item.tokens > 0 && !item.missing && (
          <Tokens
            tokens={item.tokens}
            tone="muted"
            className={`relative ${dim}`}
            hint={folder ? `Its instruction files that are on. ${ESTIMATE_HINT}` : ESTIMATE_HINT}
          />
        )}
        <Switch
          size="small"
          label={`Use ${item.path}`}
          checked={item.enabled}
          disabled={readOnly}
          onChange={(enabled) => send({ type: 'context.set', chatId, path: item.path, enabled })}
        />
      </div>
      {/* What stays on the row, open or not: its path when Settings shows paths, and its warnings. */}
      {paths.context && <span className={`pl-16 font-mono text-xs leading-[1.45] break-all text-faint ${dim}`}>{item.path}</span>}
      {folder && !item.missing && item.blocked && (
        <p className={`pt-4 pl-16 text-xs text-muted ${dim}`} data-blocked>
          {blockedText(item.blocked)}
        </p>
      )}
      {folder && !item.blocked && item.mode === 'edit' && !item.gitMode && (
        <p className={`pt-4 pl-16 text-xs text-amber ${dim}`}>{EDIT_IN_PLACE_WARNING}</p>
      )}
      {folder && <TerminalError chatId={chatId} path={item.path} errors={terminalErrors} />}
      <CardBody collapsed={!open} className="relative gap-8 pt-8 pl-16">
        {folder && item.gitMode && !item.blocked && (
          <GitModeRow item={item} mode={item.gitMode} chatId={chatId} disabled={readOnly} send={send} />
        )}
        {folder && item.mode && !item.blocked && !item.gitMode && (
          <FolderModeRow item={item} mode={item.mode} chatId={chatId} disabled={readOnly} send={send} warn={false} />
        )}
        {folder && item.unborn && (
          <span className={`text-xs text-muted ${dim}`}>Git repo with no commits yet: checked out from the first message after its first commit</span>
        )}
        {folder && item.mode === 'copy' && !item.blocked && (
          <CopyRow chatId={chatId} path={item.path} copy={item.copy} disabled={readOnly} send={send} />
        )}
        {worktree && (
          <div className="flex items-center gap-4">
            <span className="min-w-0 text-xs leading-[1.45] wrap-break-word text-muted">
              Checked out at <span className="font-mono break-all">{worktree.path}</span> on{' '}
              <span className="font-mono break-all">{worktree.branch}</span>
            </span>
            <TerminalButton chatId={chatId} path={worktree.path} what={`the checkout ${worktree.path}`} disabled={!connected} send={send} />
          </div>
        )}
        {worktree && <TerminalError chatId={chatId} path={worktree.path} errors={terminalErrors} />}
        <div className="flex flex-wrap items-start gap-x-6 gap-y-4 text-xs text-faint" data-pill-row>
          {item.section === 'files' && !item.missing && <span className={PILL}>{item.binary ? 'By path' : 'Pasted in full'}</span>}
          {item.instructions && !item.missing ? (
            <FolderInstructions item={item} chatId={chatId} readOnly={readOnly} send={send} />
          ) : item.binary || item.missing ? null : item.text.trim() ? (
            <details className="group min-w-0 flex-1">
              <summary className="flex w-fit list-none items-center gap-4 py-2 hover:text-text">
                <Chevron />
                {folder ? 'AGENTS.md' : 'Contents'}
              </summary>
              <pre className={PREVIEW}>{item.text}</pre>
            </details>
          ) : (
            <span className="py-2">{folder ? 'No AGENTS.md' : 'Empty'}</span>
          )}
        </div>
        {(folder && !item.missing) || own ? (
          <div className="flex items-center justify-end gap-4">
            {folder && !item.missing && <TerminalButton chatId={chatId} path={item.path} what={item.path} disabled={!connected} send={send} />}
            {own && (
              <Button size="small" variant="ghost" aria-label={`Remove ${item.path}`} disabled={readOnly} onClick={() => removeItem(send, chatId, item, place)}>
                Remove
              </Button>
            )}
          </div>
        ) : null}
      </CardBody>
    </div>
  )
}

/** What a folder with no instruction files at its root says. */
export const NO_FOLDER_INSTRUCTIONS = 'No AGENTS.md, CLAUDE.md or GEMINI.md'

/**
 * A folder's instruction files (AGENTS.md, CLAUDE.md, GEMINI.md at its root), one row each: its text to unfold, and
 * its own switch. They're read-only here: the user edits them in the folder. A link to or copy of an earlier one says
 * so and has no switch, as agents get it only once.
 */
function FolderInstructions({ item, chatId, readOnly, send }: {
  item: ContextItem
  chatId: string
  readOnly: boolean
  send: (m: ClientMessage) => void
}) {
  const files = item.instructions ?? []
  if (!files.length) return <span className="py-2">{NO_FOLDER_INSTRUCTIONS}</span>
  return (
    <ul className="flex min-w-0 flex-1 flex-col gap-2" aria-label={`Instruction files in ${item.path}`}>
      {files.map((file) => (
        <FolderInstructionRow key={file.name} file={file} folderOn={item.enabled} chatId={chatId} readOnly={readOnly} send={send} />
      ))}
    </ul>
  )
}

// One instruction file: its name unfolds its text below the row, full width.
function FolderInstructionRow({ file, folderOn, chatId, readOnly, send }: {
  file: FolderInstruction
  folderOn: boolean
  chatId: string
  readOnly: boolean
  send: (m: ClientMessage) => void
}) {
  const [open, setOpen] = useState(false)
  const text = file.text.trim()
  return (
    <li className="flex min-w-0 flex-col" data-instruction-file={file.name}>
      <div className={`flex min-w-0 items-center gap-6 ${file.enabled || file.sameAs ? '' : 'opacity-55'}`}>
        {file.sameAs ? (
          <span className="flex-1 py-2">
            <span className="font-mono">{file.name}</span>: same as {file.sameAs}
          </span>
        ) : (
          <button
            type="button"
            className="group flex flex-1 items-center gap-4 py-2 text-left hover:text-text disabled:hover:text-inherit"
            data-open={open || undefined}
            aria-expanded={text ? open : undefined}
            disabled={!text}
            onClick={() => setOpen(!open)}
          >
            {text ? <Chevron /> : <span className="w-10 shrink-0" />}
            <span className="font-mono">{file.name}</span>
            {!text && <span>· Empty</span>}
          </button>
        )}
        <Hint text="Read-only: edit it in the folder">
          <span className={PILL}>Read-only</span>
        </Hint>
        {!file.sameAs && !!file.tokens && <Tokens tokens={file.tokens} />}
        {!file.sameAs && (
          <Switch
            size="small"
            label={`Use ${file.path}`}
            checked={file.enabled}
            disabled={readOnly || !folderOn}
            onChange={(enabled) => send({ type: 'context.set', chatId, path: file.path, enabled })}
          />
        )}
      </div>
      {open && text && <pre className={`${PREVIEW} mt-2`}>{file.text}</pre>}
    </li>
  )
}

/** How agents may write in a folder that isn't a git repo: its mode, or why Kothar keeps it read only. */
export function FolderModeRow({ item, mode, chatId, disabled, send, warn = true }: {
  item: ContextItem
  mode: FolderMode
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
  // Whether it says editing in place can't be undone; the Context tab's row says it already.
  warn?: boolean
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-8 gap-y-4 text-sm ${item.enabled ? '' : 'opacity-55'}`}>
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
      {warn && !item.blocked && mode === 'edit' && <p className="basis-full text-xs text-amber">{EDIT_IN_PLACE_WARNING}</p>}
    </div>
  )
}

/**
 * Where agents edit a git folder, for this chat and its subagents: in the folder itself, or on a branch of their own
 * in the work folder. The choice the folder inherits (Settings → General, or a chat above) is marked.
 */
export function GitModeRow({ item, mode, chatId, disabled, send }: {
  item: ContextItem
  mode: GitMode
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-8 gap-y-4 text-sm ${item.enabled ? '' : 'opacity-55'}`}>
      <span className="flex-1 shrink-0 text-muted">Agents edit</span>
      <Select
        variant="chip"
        label={`Where agents edit ${item.path}`}
        value={mode}
        disabled={disabled}
        hint={`${GIT_MODE_UI[mode].about} ${GIT_MODE_HINT}`}
        options={GIT_MODES.map((value) => ({ value, label: GIT_MODE_UI[value].label }))}
        onChange={(value) => send({ type: 'context.gitMode', chatId, path: item.path, mode: value as GitMode })}
      />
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

/** What a typed path is taken for when Enter adds it: a file when its last part has an extension, else a folder. */
export const guessSection = (path: string): 'folders' | 'files' => (/\.[^/.]+$/.test(path.replace(/\/+$/, '')) && !path.endsWith('/') ? 'files' : 'folders')

/**
 * The Context tab's one Add row, under its folders and files. In the desktop app the system pickers come first (Add
 * folder…, Add files…) and Type a path opens a box for a copied path; a browser tab can only type, so its box shows.
 */
function AddRow({ chatId, disabled, send, pickers }: {
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
  pickers?: Pickers
}) {
  const [path, setPath] = useState('')
  const [typing, setTyping] = useState(!pickers)
  const [error, setError] = useState<string>()
  const [adding, setAdding] = useState<string>()
  const errorId = useId()
  const add = (section: 'folders' | 'files', path: string, done?: () => void) => {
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
  const submit = (section?: 'folders' | 'files') => {
    const typed = path.trim()
    if (disabled || !typed || adding) return
    setAdding(typed)
    add(section ?? guessSection(typed), typed, () => {
      setPath((current) => (current.trim() === typed ? '' : current))
      if (pickers) setTyping(false)
    })
  }
  const pick = async (section: 'folders' | 'files') => {
    if (!pickers) return
    if (section === 'files') {
      for (const picked of await pickers.pickFiles('Add files')) add('files', picked)
      return
    }
    const picked = await pickers.pickFolder('Add a folder')
    if (picked) add('folders', picked)
  }
  const form = typing && (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <input
        className="min-w-0 font-mono text-sm"
        aria-label="Add a folder or file by path"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="/path/to/folder or file.md"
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
      <span className="flex flex-wrap justify-end gap-6">
        <Button type="button" size="small" disabled={disabled || !path.trim() || !!adding} onClick={() => submit('folders')}>
          Add folder
        </Button>
        <Button type="button" size="small" disabled={disabled || !path.trim() || !!adding} onClick={() => submit('files')}>
          Add file
        </Button>
      </span>
      {error && (
        <div id={errorId}>
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </form>
  )
  return (
    <div className="flex flex-col gap-8 px-8 pt-4" data-add-row>
      {pickers && (
        <div className="flex flex-wrap items-center gap-x-12 gap-y-6">
          <Button type="button" size="small" disabled={disabled} onClick={() => void pick('folders')}>
            Add folder…
          </Button>
          <Button type="button" size="small" disabled={disabled} onClick={() => void pick('files')}>
            Add files…
          </Button>
          {/* Quiet text, no box: wrapped onto its own line, it starts at the same edge as the buttons and rows. */}
          <button
            type="button"
            className="min-h-24 text-sm text-muted hover:text-text disabled:text-faint"
            aria-expanded={typing}
            disabled={disabled}
            onClick={() => (typing ? closeTyping() : setTyping(true))}
          >
            Type a path
          </button>
        </div>
      )}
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

/** What agents in a chat may do, in one line, from what its switches and enabled folders resolve to. */
export function accessSummary(layers: PermissionSwitches[], workFolder: WorkFolder, items: ContextItem[] = []) {
  const on = (name: PermissionSwitch) => switchedOn(name, ...layers, workFolder)
  if (allowsAll(...layers, workFolder)) return { parts: ['Allow all', 'no sandbox', 'nothing asks'], warn: true }
  const inPlace = items.filter((i) => i.section === 'folders' && i.enabled && i.mode === 'edit' && !i.git && !i.blocked && !i.missing).length
  const writes = `writes in work folder${inPlace ? ` + ${inPlace} folder${inPlace === 1 ? '' : 's'}` : ''}`
  const reads = on('autoRead') ? [] : [on('autoReadInSpace') ? 'reads outside the space ask' : 'reads outside ask']
  const asks = [...reads, ...(on('autoFetch') ? [] : ['web pages ask'])]
  if (editsAnywhere(...layers, workFolder)) return { parts: ['Not sandboxed', `${writes}, elsewhere asks`, 'commands ask', ...asks], warn: true }
  if (!workFolder.canSandbox) return { parts: ['Not sandboxed', 'runs only with edits outside allowed'], warn: true }
  const commands = !on('autoRunCommands') ? 'commands ask' : on('autoNetworkCommands') ? 'commands run' : 'network asks'
  return { parts: ['Sandboxed', writes, commands, ...asks], warn: false }
}

// Kothar's own tabs; an extension's panel is `extension:<extension>/<panel>` (extensionTabId).
type PanelTabId = string
const TAB_LABEL: Record<string, string> = { context: 'Context' }

const MENU_ITEM = 'flex min-h-26 items-center gap-6 rounded-sm px-12 py-4 text-sm outline-none data-disabled:text-faint data-highlighted:bg-raised'
const MENU_LABEL = 'px-12 pt-6 pb-2 text-xs font-medium text-muted'

/**
 * The Context heading's ⋯ More menu: extensions' lines about this chat (Extension.statusLine), each opening its
 * extension's Settings page, then the actions extensions add for this chat, under each extension's name, then Show
 * token counts.
 */
function ContextMore({ chatId, lines, commands, names, disabled, send }: {
  chatId: string
  lines: StatusLineInfo[]
  commands: CommandInfo[]
  // Extension id → display name; an extension missing here is named by its id.
  names: ReadonlyMap<string, string>
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  const open = useContext(SettingsLinkContext)
  const tokensShown = useTokenCountsShown()
  const groups = new Map<string, CommandInfo[]>()
  for (const c of commands) groups.set(c.extension, [...(groups.get(c.extension) ?? []), c])
  return (
    <DropdownMenu.Root modal={false}>
      <Hint text="More">
        <DropdownMenu.Trigger asChild>
          <Button variant="ghost" size="icon" className="shrink-0" aria-label="More">
            ⋯
          </Button>
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content asChild align="end" sideOffset={4} collisionPadding={8}>
          <m.div
            className="z-30 flex max-w-320 min-w-200 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none"
            initial={MOTION.menu.initial}
            animate={MOTION.menu.animate}
            transition={MOTION.menu.transition}
          >
            {lines.length > 0 && (
              <DropdownMenu.Group aria-label="What extensions do here">
                {lines.map((line) => {
                  const name = names.get(line.extension) ?? line.extension
                  const item = (
                    <DropdownMenu.Item
                      key={line.extension}
                      className={`${MENU_ITEM} items-baseline`}
                      disabled={!open}
                      aria-label={open ? `${name}: ${line.text}. Open ${name} in Settings` : undefined}
                      onSelect={() => open?.(`extension:${line.extension}`)}
                    >
                      <span className="max-w-[60%] min-w-[min(12ch,100%)] shrink-0 font-semibold wrap-break-word text-text">{name}</span>
                      <span className={`min-w-0 flex-1 wrap-break-word ${TONES[line.tone ?? 'muted']}`}>{line.text}</span>
                    </DropdownMenu.Item>
                  )
                  return line.hint ? (
                    <Hint key={line.extension} text={line.hint} side="left">
                      {item}
                    </Hint>
                  ) : (
                    item
                  )
                })}
              </DropdownMenu.Group>
            )}
            {lines.length > 0 && groups.size > 0 && <DropdownMenu.Separator className="my-4 border-t border-border" />}
            {[...groups].map(([extension, list]) => {
              const name = names.get(extension) ?? extension
              return (
                <DropdownMenu.Group key={extension} aria-label={name}>
                  <DropdownMenu.Label className={MENU_LABEL}>{name}</DropdownMenu.Label>
                  {list.map((c) => {
                    const item = (
                      <DropdownMenu.Item
                        key={c.id}
                        className={MENU_ITEM}
                        disabled={disabled}
                        onSelect={() => send({ type: 'extension.command', chatId, extension, command: c.id })}
                      >
                        {c.label}
                      </DropdownMenu.Item>
                    )
                    return c.hint ? (
                      <Hint key={c.id} text={c.hint} side="left">
                        {item}
                      </Hint>
                    ) : (
                      item
                    )
                  })}
                </DropdownMenu.Group>
              )
            })}
            {(lines.length > 0 || groups.size > 0) && <DropdownMenu.Separator className="my-4 border-t border-border" />}
            {/* The same setting as Settings → Appearance → Token counts. */}
            <DropdownMenu.CheckboxItem
              className={MENU_ITEM}
              checked={tokensShown}
              onCheckedChange={(checked) => showTokenCounts(checked === true)}
              onSelect={(e) => e.preventDefault()}
            >
              <span className="w-12 shrink-0 text-accent" aria-hidden>
                <DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator>
              </span>
              Show token counts
            </DropdownMenu.CheckboxItem>
          </m.div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3l1.5 1.75h5c.83 0 1.5.67 1.5 1.5v5.75c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5Z" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Where this space's agents work: a quiet row at the end of Folders, with Show in Finder and Open in Terminal. Its path
 * is Kothar's own (a folder named by the space's id), so it shows only when Settings shows paths in the Context panel.
 */
function WorkFolderRow({ chatId, path, disabled, send, errors }: {
  chatId: string
  path: string
  disabled: boolean
  send: (m: ClientMessage) => void
  errors?: TerminalErrors
}) {
  const paths = usePathsShown()
  return (
    <section className="flex flex-col px-8" aria-label="Work folder" data-quiet-row>
      <div className="flex min-h-24 min-w-0 items-center gap-4 text-sm text-muted">
        <span className="min-w-0 flex-1">Work folder</span>
        <Hint text="Show in Finder">
          <Button
            variant="ghost"
            size="icon"
            className="grid shrink-0 place-items-center"
            aria-label="Show the work folder in Finder"
            disabled={disabled}
            onClick={() => send({ type: 'reveal', path })}
          >
            <FolderIcon />
          </Button>
        </Hint>
        <TerminalButton chatId={chatId} path={path} what="the work folder" disabled={disabled} send={send} />
      </div>
      {paths.context && <span className="font-mono text-xs leading-[1.45] break-all text-faint">{path}</span>}
      <TerminalError chatId={chatId} path={path} errors={errors} />
    </section>
  )
}

export const SETUP_SCRIPT_ABOUT = "Runs in each new subagent's copy of a git folder before its first message, such as npm ci."

// A space's install command for its subagents' own copies (worktrees): a quiet row showing it (or None) that opens its
// box on a click. Saved when the box loses focus.
function SetupScriptRow({ chatId, script, disabled, send }: {
  chatId: string
  script: string
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  const [draft, setDraft] = useState(script)
  const [saved, setSaved] = useState(script)
  const { open, toggle } = useOpen(`install:${chatId}`)
  if (saved !== script) {
    setSaved(script)
    setDraft(script)
  }
  const shown = script.trim().split('\n')[0] ?? ''
  return (
    <section className="relative flex flex-col gap-6 rounded-md px-8" aria-label="Install command" data-quiet-row>
      <button
        type="button"
        className="group flex min-h-24 min-w-0 items-center gap-8 text-left text-sm text-muted"
        aria-expanded={open}
        data-open={open || undefined}
        onClick={toggle}
      >
        <span className="shrink-0">Install command</span>
        <span className={`min-w-0 flex-1 basis-0 truncate ${shown ? 'font-mono text-xs text-faint' : 'text-faint'}`}>{shown || 'None'}</span>
        <Chevron />
      </button>
      {open && <span className="text-xs text-faint">{SETUP_SCRIPT_ABOUT}</span>}
      {open && (
        <textarea
          className="block w-full resize-y px-8 py-6 font-mono text-xs leading-[1.5] focus:border-accent disabled:text-muted"
          aria-label="Install command"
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
      )}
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
  const known = here.includes(tab)
  // A tab moved to the left sidebar (or gone) leaves this one on its first tab.
  const shown: PanelTabId = known && chat ? tab : (here[0] ?? 'context')
  const width = usePanelWidth('context')
  const drop = usePanelDrop(props, shown)
  // Icons hidden in Settings → Appearance leave the row (icon-visibility.ts); the open tab stays.
  const choices = useIconChoices()
  const movable = useRowItems(items)
  const tabs: TabEntry[] = rowEntries(
    sideEntries(arranged.right, panels, keys),
    shown,
    choices,
  )
  // With one tab, the bar has nothing to pick (sidebar-nav.tsx); it shows as icons or a list, as Appearance says.
  const bar = useTabBarShown('right', tabs)
  const style = useNavStyle('right')
  return (
    <aside className="relative flex shrink-0 flex-col border-l bg-panel" style={{ width }} aria-label="Context" {...drop.handlers}>
      <ResizeHandle panel="context" />
      {drop.overlay}
      <SidebarTabBar
        side="right"
        bar={bar}
        style={style}
        tabs={tabs}
        active={shown}
        choose={(id) => chooseSideTab('right', id)}
        move={(id, side, index) => movePanel(movable, id, side, index)}
        hide={(id) => showIcon(id, false)}
        toggle={hide && <PanelToggle side="right" label="Right sidebar" noun="right sidebar" open toggle={hide} action="toggleContextPanel" />}
      />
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
  // Whether the tab is still showing Context when a drop's answer comes back, for that answer's callback.
  const showing = useRef(false)
  // oxlint-disable-next-line react/refs -- the latest value, for a callback after this render
  showing.current = canAdd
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

// Brings an element into view as it mounts. One function for every element, so React calls it only on mount.
const scrollIntoViewOnMount = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' })

/** A dropped folder or file the chat couldn't take, kept in view until dismissed or the next drop. */
function DropFailed({ failure, dismiss }: { failure: DropFailure; dismiss: () => void }) {
  return (
    <div ref={scrollIntoViewOnMount} role="alert" className="flex items-start gap-6 pr-12">
      <div className="min-w-0 flex-1 wrap-break-word">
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
  const { chatId, items, chats, readOnly, connected, send, hide, pickers, tab: shown } = props
  const settled = useSettled(items !== undefined)
  const locked = readOnly || !connected
  const sourceOf = (item: ContextItem) =>
    item.from === GLOBAL_CONTEXT ? GLOBAL_SOURCE : (chats.find((c) => c.id === item.from)?.name ?? item.from)
  const chat = chats.find((c) => c.id === chatId)
  const ownSource = OWN_SOURCE[chat?.parentId ? 'subagent' : 'space']
  // A worker follows its space's switches unless it has its own.
  const above = chat ? lineOf(chats, chat).slice(1) : []
  // The space's work folder, once its first message has picked one.
  const workDir = chat && !chat.extension ? (above.at(-1) ?? chat).workDir : undefined
  const extensionUi = props.extensionUi?.chatId === chatId ? props.extensionUi : undefined
  // A popup panel opens over the chat instead (extension-popups.tsx).
  const extensionTabs: ExtensionTab[] = chat ? (extensionUi?.panels ?? []).filter((p) => p.placement !== 'popup' && p.placement !== 'context' && p.placement !== 'header' && p.tab !== false) : []
  const contextSections = chat ? (extensionUi?.panels ?? []).filter((p) => p.placement === 'context') : []
  const extensionNames = useMemo(() => new Map((props.extensions ?? []).map((e) => [e.id, e.name])), [props.extensions])
  const extensionTab = extensionTabs.find((p) => extensionTabId(p.extension, p.id) === shown)
  const panelView = extensionTab && props.panelViews?.[panelKey(chatId, extensionTab.extension, extensionTab.id)]
  // The Context tab's total: what every message of this chat starts with, as Settings → Tools and context counts it.
  // Asked again when an item, a switch, an extension or a Context section (Pinned) changes: a pin or an unpin redraws
  // Pinned without touching the items.
  const sectionsKey = contextSections.map((p) => JSON.stringify(props.panelViews?.[panelKey(chatId, p.extension, p.id)]?.view ?? null)).join('|')
  const countsKey = shown === 'context' ? `${(items ?? []).map((i) => `${i.path}:${i.enabled}:${i.tokens}`).join('|')}#${sectionsKey}` : ''
  const cost = useToolCost(send, connected && shown === 'context' && !!chat, props.extensions ?? [], chatId, countsKey)
  const panelTitle = extensionTab?.title ?? TAB_LABEL[shown] ?? ''
  const tabView = useMemo(() => withoutTabHeading(panelView?.view, panelTitle), [panelView?.view, panelTitle])
  // By the tab's names, not the tab object, which is new on every render.
  const tabExtension = extensionTab?.extension
  const tabPanel = extensionTab?.id
  useEffect(() => {
    if (connected && tabExtension && tabPanel) send({ type: 'extension.panel.get', chatId, extension: tabExtension, panel: tabPanel })
  }, [chatId, connected, tabExtension, tabPanel, send])
  // Your instructions: the chat's own AGENTS.md first, then those of the chats above it, then files linked from other
  // apps. The global AGENTS.md (About you) isn't a card: it's edited only in Settings.
  const aboutYou = aboutYouOf(items)
  const instructionCards = (items ?? [])
    .filter((item) => item.section === 'agents' && item !== aboutYou)
    .sort((a, b) => rank(a, chatId) - rank(b, chatId))
  const pathItems = (items ?? []).filter((item) => item.section !== 'agents')
  // The total and what else every message starts with wait for this chat's items, so nothing is counted for the wrong
  // chat. The total is everything sent, Learned included, as the rows below add up to it.
  const counted = cost?.chat?.id === chatId && items !== undefined && !props.itemsStale ? cost : undefined
  const aboutYouTokens = aboutYou?.enabled && !aboutYou.missing ? (aboutYou.tokens ?? 0) : 0
  const every = counted && everyMessage(counted, aboutYouTokens, tokensOf(instructionCards) + tokensOf(pathItems) + aboutYouTokens)
  const subagent = !!chat?.parentId
  const card = (item: ContextItem, listed: ContextItem[]) => {
    const names = distinctNames(listed.map((i) => i.path))
    return (
      <m.div key={item.path} {...MOTION.collapse} initial={settled.current && MOTION.collapse.initial}>
        {item.section === 'agents' ? (
          <InstructionCard
            item={item}
            chatId={chatId}
            title={instructionsTitle(item, chatId, sourceOf(item), chat?.name ?? '', subagent)}
            source={sourceOf(item)}
            readOnly={locked}
            send={send}
            worker={chat?.worker}
          />
        ) : (
          <PathRow
            item={item}
            chatId={chatId}
            source={sourceOf(item)}
            ownLabel={ownSource}
            readOnly={locked}
            send={send}
            worktree={item.git ? chats.find((c) => c.id === item.from)?.worktrees?.[item.path] : undefined}
            terminalErrors={props.terminalErrors}
            connected={connected}
            place={listed.filter((i) => i.from === chatId).indexOf(item)}
            name={names.get(item.path)}
          />
        )}
      </m.div>
    )
  }
  // Extensions' lines and actions for this chat, in the heading's ⋯ menu.
  const more = shown === 'context' && chat ? (
    <ContextMore
      chatId={chatId}
      lines={extensionUi?.statusLines ?? []}
      commands={extensionUi?.commands ?? []}
      names={extensionNames}
      disabled={locked}
      send={send}
    />
  ) : undefined
  // Extensions' Context sections (ExtensionPanel placement 'context'), such as Pinned: in This space, after its files.
  const extensionSections = contextSections.map((panel) => (
    <ContextExtensionSection
      key={extensionTabId(panel.extension, panel.id)}
      chatId={chatId}
      panel={panel}
      view={props.panelViews?.[panelKey(chatId, panel.extension, panel.id)]}
      connected={connected}
      send={send}
      hide={hide}
    />
  ))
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
        {!opensWith(extensionTab ? tabView : undefined, panelTitle) && (
          <PanelHeading
            title={panelTitle}
            actions={
              shown === 'context' && (counted || more) ? (
                <>
                  {counted && (
                    <Tokens
                      tokens={counted.tokens}
                      tone="muted"
                      className="mr-6"
                      hint={`What every message here starts with: your instructions, folders and files, Pinned, and what’s listed under Also in every message. ${ESTIMATE_HINT}`}
                    />
                  )}
                  {more}
                </>
              ) : extensionTab && tabView?.type === 'stack' && tabView.header?.length ? (
                <ExtensionViewer
                  extension={extensionTab.extension}
                  view={{ type: 'row', children: tabView.header }}
                  name={panelTitle}
                  act={(action) => send({ type: 'extension.panel.action', chatId, extension: extensionTab.extension, panel: extensionTab.id, action })}
                  set={(key, value) => send({ type: 'extension.space.set', chatId, extension: extensionTab.extension, key, value })}
                  reveal={(path) => send({ type: 'reveal', path })}
                />
              ) : undefined
            }
          />
        )}
        {shown === 'context' &&
          failures.map((failure) => <DropFailed key={failure.path} failure={failure} dismiss={() => dismiss(failure.path)} />)}
        {shown === 'context' && (
          // Sections sit 20 px apart, the biggest gap in the tab, so each reads as its own (DESIGN.md, Whitespace).
          <div className="flex flex-col gap-20" data-context-sections>
            {instructionCards.length > 0 && (
              <PanelSection id="instructions" title={YOUR_INSTRUCTIONS} tokens={counted && sectionTotal(instructionCards)}>
                <div className="flex flex-col gap-8 pr-12">
                  <AnimatePresence initial={false}>{instructionCards.map((item) => card(item, instructionCards))}</AnimatePresence>
                </div>
              </PanelSection>
            )}
            {!chat?.extension && (
              <PanelSection
                id="paths"
                title={pathItems.some((item) => item.section === 'files') ? 'Folders and files' : 'Folders'}
                tokens={counted && sectionTotal(pathItems)}
                missing={pathItems.filter((item) => item.missing).length}
              >
                <div className="flex flex-col pr-12">
                  {(['folders', 'files'] as const).map((section) => {
                    const listed = pathItems.filter((item) => item.section === section)
                    return (
                      <div key={section} className="flex flex-col" data-path-list={section}>
                        <AnimatePresence initial={false}>{listed.map((item) => card(item, listed))}</AnimatePresence>
                      </div>
                    )
                  })}
                  {items && !pathItems.length && <p className="px-8 text-sm text-faint">{NO_PATHS}</p>}
                  <AddRow chatId={chatId} disabled={locked} send={send} pickers={pickers} />
                </div>
                {/* Where this space's agents work, and what runs in each subagent's own copy first: quiet rows at the end. */}
                {(workDir || !chat?.parentId) && (
                  <div className="flex flex-col gap-2 pr-12">
                    {workDir && <WorkFolderRow chatId={chatId} path={workDir} disabled={!connected} send={send} errors={props.terminalErrors} />}
                    {chat && !chat.parentId && <SetupScriptRow chatId={chatId} script={chat.setupScript ?? ''} disabled={locked} send={send} />}
                  </div>
                )}
              </PanelSection>
            )}
            {/* Extensions' Context sections (ExtensionPanel placement 'context'), such as Pinned. */}
            {extensionSections}
            {every && <EveryMessage parts={every} />}
          </div>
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

