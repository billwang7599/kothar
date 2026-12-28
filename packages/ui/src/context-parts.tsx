// The few parts of a space's folders and permissions the window needs at launch, without the folders panel's rows
// (context-panel.tsx, which loads with the panel): the permission switches' names, Allow all's confirm, the one-line
// access summary, About you's file, the folder button's icon and what a drop on it adds.
import { useRef, useState, type DragEvent } from 'react'
import {
  allowsAll,
  ASK_FIRST_COMMANDS,
  BUILT_IN_PROFILES,
  editsAnywhere,
  GLOBAL_CONTEXT,
  PERMISSION_SWITCHES,
  switchedOn,
  type ContextItem,
  type PermissionSwitch,
  type PermissionSwitches,
  type WorkFolder,
} from '@kothar/core/shared'
import { confirm } from './controls.tsx'
import { folderName } from './state.ts'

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
      'folders added to it. Reads outside it ask, as do paths that lead out through .. or a symlink. Logins, keys ' +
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
// What Allow all does, shown under it while it's on: the Allow all profile's own words.
export const ALLOW_ALL_ON = BUILT_IN_PROFILES.find((p) => p.id === 'allow-all')!.about

/** Turns Allow all on only once the user says yes in a danger confirm; turning it off never asks. */
export async function setAllowAll(enabled: boolean, scope: string, apply: (enabled: boolean) => void) {
  const body =
    'Agents run without the sandbox, and every request is approved without asking: logins and keys, merging or ' +
    'discarding a subagent’s changes, and forget. Only folders set to Read only stay read only.'
  if (enabled && !(await confirm({ text: `Allow everything ${scope}?`, body, ok: 'Allow all', danger: true }))) return
  apply(enabled)
}

export const FOLDED_SWITCHES = `The other ${PERMISSION_SWITCHES.length - 1} switches and the allowed SSH hosts are kept, but not used while Allow all is on.`

/** The global AGENTS.md among a chat's context items, for Settings → Agents → About you. */
export const aboutYouOf = (items: readonly ContextItem[] | undefined) =>
  items?.find((item) => item.section === 'agents' && item.from === GLOBAL_CONTEXT && !item.linked)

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

/** In the desktop app, folders and files dropped on the folders panel or its button are added to the space. */
export function useDropPaths(add: ((dropped: ReturnType<typeof droppedPaths>) => void) | undefined, pickers?: Pickers) {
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

/** What agents in a chat may do, in one line, from what its switches and folders resolve to. */
export function accessSummary(layers: PermissionSwitches[], workFolder: WorkFolder, items: ContextItem[] = []) {
  const on = (name: PermissionSwitch) => switchedOn(name, ...layers, workFolder)
  if (allowsAll(...layers, workFolder)) return { parts: ['Allow all', 'no sandbox', 'nothing asks'], warn: true }
  const inPlace = items.filter((i) => i.section === 'folders' && i.mode === 'edit' && !i.git && !i.blocked && !i.missing).length
  const writes = `writes in work folder${inPlace ? ` + ${inPlace} folder${inPlace === 1 ? '' : 's'}` : ''}`
  const reads = on('autoRead') ? [] : [on('autoReadInSpace') ? 'reads outside the space ask' : 'reads outside ask']
  const asks = [...reads, ...(on('autoFetch') ? [] : ['web pages ask'])]
  if (editsAnywhere(...layers, workFolder)) return { parts: ['Not sandboxed', `${writes}, elsewhere asks`, 'commands ask', ...asks], warn: true }
  if (!workFolder.canSandbox) return { parts: ['Not sandboxed', 'runs only with edits outside allowed'], warn: true }
  const commands = !on('autoRunCommands') ? 'commands ask' : on('autoNetworkCommands') ? 'commands run' : 'network asks'
  return { parts: ['Sandboxed', writes, commands, ...asks], warn: false }
}

export function FolderIcon() {
  return (
    <svg className="shrink-0" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3l1.5 1.75h5c.83 0 1.5.67 1.5 1.5v5.75c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5Z" strokeLinejoin="round" />
    </svg>
  )
}

export type DropFailure = { path: string; error: string }
export const dropFailureText = ({ path, error }: DropFailure) => `Couldn't add ${folderName(path)}. ${error}`
