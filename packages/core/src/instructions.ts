// Joins a session's instructions from plain data, in the README's order (Instructions). The core gathers each part
// (asking extensions, reading files) and this only orders and formats them, so it can be tested alone.
import { folderLines, type FolderPlace } from './folder-modes.ts'
import { estimateTokens, type ContextItem } from './shared.ts'
import { WORKERS_PROMPT } from './workers.ts'
import { corePromptLink } from './core-prompts.ts'

export const WRITE_RULES =
  'You can write files only in your work folder, in attached folders set to Edit in place and in git folders edited ' +
  'in place. Every other folder is read-only to you: writes there fail.'
// Kothar's sandbox keeps a Chrome an agent starts itself from saving to the login keychain; without these flags
// macOS showed the user a keychain dialog. machine.ts (NO_DIALOG_RULES) now stops the dialog; this keeps an agent's
// Chrome off the keychain, so it doesn't run into that error at all. Sent only to sandboxed sessions, with no browser
// tools in it: Browser's own instructions say to use its tools.
export const BROWSER_LAUNCH_RULES =
  'If you start Chrome or Chromium yourself (Playwright, Puppeteer, `--headless --screenshot`), always pass ' +
  '`--use-mock-keychain --password-store=basic`, so it never touches the macOS keychain.'
export const FOLDER_RULES =
  "The user sets how you may write in each attached folder that isn't a git repo, as its mode in the space's " +
  'folders panel (the folder button at the top of the chat). To write in one you can\'t, ask them to change its mode ' +
  'there:'
export const CHECKOUT_RULES =
  'Each git folder in your context is checked out in your work folder on a branch of its own, from its last ' +
  "commit, so changes the user hasn't committed aren't in it. Work and commit in the checkout:"

// Settings → General → Where agents edit: In the folder. Like a checkout, made in code: the core decides which folders
// these are (folder-modes.ts), the agent only reads where to write.
export const IN_PLACE_RULES =
  'You edit these git folders in place: write and commit in the folder itself, on the branch it has checked out. ' +
  'Subagents you start each work in a copy of their own (unless the user turned that off), and their changes come ' +
  "back for review. The user may have work of their own there that isn't committed, so never discard, stash, reset " +
  "or switch branches unless they ask. Kothar doesn't make branches or checkouts of these for you:"

export const WORKER_CHECKOUT_RULES =
  "These checkouts are your own, made for this task from the last commit of the space's branch (or of the folder, " +
  'when the space edits it in place): no other chat edits them, and your ' +
  "changes aren't in the space's branch until they're reviewed and merged after your report. Commit your work there " +
  "with clear messages; anything left uncommitted is committed for you when it's merged."

// A worker's chat closes once its lead has its reply, so a worker that ends its turn to wait is never woken.
export const WORKER_END_RULES =
  'Your reply at the end of this turn is your report to your lead, and then this chat closes. Nothing wakes it ' +
  'again: not a process ending, not CI finishing, not a message. So wait for tests, builds and checks in the ' +
  'foreground, and end your turn only when your report is final.'

export const NO_COMMITS_RULES =
  "These git folders have no commits yet, so Kothar hasn't checked them out: use them as the folder modes below " +
  'say. Each is checked out in your work folder from the first message after its first commit:'

// Every chat's replies are read in Kothar, which turns these links into clickable files and pictures (markdown.tsx).
export const FILE_RULES =
  'When you create or save a file the user may want to open (a screenshot, render, document, report or export), ' +
  'link it in your reply as [name](</absolute/path>), with the path in angle brackets so spaces in it work: Kothar ' +
  'makes it a link that opens the file. Also show an image (png, jpg, gif, webp, svg) inline with ' +
  '![caption](</absolute/path.png>). The file must be in your folders.'

// Every chat that runs commands: a name or pattern can match the user's own apps (kill-by-name.ts refuses the commands
// on engines that ask before running one; this covers the rest).
export const PROCESS_RULES =
  'Never stop processes by name or pattern: no pkill, killall, `pgrep | xargs kill` or any other name match, even a ' +
  'narrow one. Stop only processes you started yourself, by the PID you noted when you started them, or with ' +
  "stop_process for ones started through start_process. If you don't know the PID, leave the process running and say so."

// Attached folders that aren't on disk. The session starts in the work folder instead, which agents took for the
// project. An external drive that isn't connected looks the same, so it never says deleted.
export const missingFolderRules = (folders: Pick<ContextItem, 'path' | 'worktree'>[]) => {
  const one = folders.length === 1
  const paths = folders.map((f) => f.path).join(', ')
  const worktrees = folders.flatMap((f) => (f.worktree ? [f.worktree] : []))
  return (
    `${one ? `The attached folder ${paths} isn't` : `These attached folders aren't`} where Kothar last found ${one ? 'it' : `them: ${paths}`} ` +
    `(moved, renamed, or on a drive that isn't connected), so you can't read or change ${one ? 'it' : 'them'} now. Don't take ` +
    `an empty folder, such as your work folder, for the project, and don't create ${one ? 'it' : 'them'} again there. If the ` +
    "task needs it, tell the user, who can fix it in the space's Folders and files panel." +
    (worktrees.length ? ` Leave ${worktrees.join(', ')} as it is: git works there again once the folder is back.` : '')
  )
}

// own: a worker's own worktree (worker-checkouts.ts), not the space's.
type InstructionCheckout = { folder: string; path: string; branch: string; own?: boolean }

// One extension's block among the context items (ExtensionContextInstruction), as the core checked it.
export type ContextBlock = {
  extension: string
  title: string
  text: string
  place: 'before-agents' | 'after-agents'
  counted: 'context' | 'own'
}

export type InstructionParts = {
  // An extension's own chat (Home) gets its extension's role instructions first.
  role?: string
  // Set while sandboxed: the chat may write only here.
  workDir?: string
  checkouts: InstructionCheckout[]
  // The attached folders that aren't git repos, each with its mode.
  folders: FolderPlace[]
  // What extensions add (Extension.instructions), already trimmed, in extension order.
  extensions: string[]
  // "What you can use": what the chat can use from Kothar and each extension, and the nudge to combine them
  // (core-prompts.ts), for a session with Kothar's tools.
  toolbox?: string
  // Settings → Agents › Subagents' instructions, for a chat that may start workers.
  workers?: string
  // The memory extension's instructions, already trimmed.
  memory: string[]
  // What extensions keep among the context items (Extension.contextInstructions), already checked and trimmed, in
  // extension order.
  blocks?: ContextBlock[]
  // A worker's view of its parent's memory, frozen at launch.
  parentView?: string
  // A chat below another, for one task.
  worker?: boolean
  // The chat's context items, in order.
  items: ContextItem[]
  // The attached folders that aren't on disk now.
  missingFolders?: Pick<ContextItem, 'path' | 'worktree'>[]
  // Whose text each part is, for the Inspector: the extension id of each of extensions (in order), of memory, and of
  // role (the extension whose chat this is).
  sources?: { extensions: string[]; memory?: string; role?: string }
}

// A context item as the session sees it: a file pasted in full and tagged, a folder as its instruction files (each
// once), other items as they are.
export const contextTextOf = (items: ContextItem[]) => contextPartsOf(items).map((part) => part.text)

// Each item's ≈tokens as a session gets it (a folder: its instruction files), and each instruction file's own, for the
// folders panel. The same text and estimate as Settings → Tools and context.
export const withTokens = (items: ContextItem[]): ContextItem[] =>
  items.map((item) => {
    if (item.instructions) {
      const instructions = item.instructions.map((file) => (file.sameAs ? file : { ...file, tokens: estimateTokens(file.text.trim()) }))
      const tokens = instructions.reduce((sum, file) => sum + (file.tokens ?? 0), 0)
      return { ...item, instructions, tokens }
    }
    const tokens = contextPartsOf([item]).reduce((sum, part) => sum + estimateTokens(part.text), 0)
    return { ...item, tokens }
  })

// What agents are told of a file that's there but can't be read just now, after what it is.
const UNREADABLE = "Kothar can't read that file just now, so you don't have what it says. Tell the user once."

// Each piece of text an item gives the session, with the file it comes from.
const contextPartsOf = (items: ContextItem[]) =>
  items.flatMap(({ section, path, text, binary, unreadable, instructions }): { path: string; label: string; text: string }[] => {
    if (instructions) {
      return instructions.flatMap((file) => {
        const text = file.unreadable ? `${file.path} holds this project's instructions, but ${UNREADABLE}` : file.text.trim()
        return !file.sameAs && text ? [{ path: file.path, label: CONTEXT_LABELS.agents, text }] : []
      })
    }
    const label = CONTEXT_LABELS[section] ?? 'Context'
    if (binary) return [{ path, label, text: `The file ${path} is not text, so it isn't pasted here. Open it with your tools when you need it.` }]
    if (unreadable) return [{ path, label, text: `${section === 'files' ? `The user attached ${path}` : `The user keeps instructions for you in ${path}`}, but ${UNREADABLE}` }]
    if (!text.trim()) return []
    return [{ path, label, text: section === 'files' ? `<file path="${path}">\n${text.trimEnd()}\n</file>` : text.trim() }]
  })

// One labelled part of a session's instructions, for the Inspector: joined with a blank line they make the
// instructions exactly (buildInstructions). extension: the id of the extension whose text it is.
export type InstructionSection = {
  source: 'core' | 'context' | 'extension'
  label: string
  text: string
  extension?: string
  // Where the user edits this core text: a Settings page, with #anchor (kothar:settings/<this>).
  settings?: string
  // An extension's block among the context items (Extension.contextInstructions): its title and where it's counted,
  // Settings → Tools and context ('context') or a panel of the extension's own too ('own').
  block?: { title: string; counted: 'context' | 'own' }
}

export const instructionSections = (parts: InstructionParts): InstructionSection[] => {
  const { role, workDir, checkouts, folders, toolbox, extensions, workers, memory, parentView, worker, items } = parts
  const core = (label: string, text: string): InstructionSection => ({ source: 'core', label, text })
  const from = (extension: string | undefined, label: string, text: string): InstructionSection =>
    extension ? { source: 'extension', label, text, extension } : core(label, text)
  const ids = parts.sources?.extensions ?? []
  // Git folders edited in place have their own section; a blocked one is read only like any folder.
  const plainFolders = folders.filter((f) => !f.repo || f.blocked)
  return [
    ...(role ? [from(parts.sources?.role, 'Role of this chat', role)] : []),
    ...(workDir !== undefined ? [core('Where you can write', `${WRITE_RULES}\nYour work folder: ${workDir}`)] : []),
    ...(checkouts.length
      ? [
          core(
            'Git checkouts',
            [
              CHECKOUT_RULES,
              ...checkouts.map((c) => `- ${c.folder}: ${c.path} (branch ${c.branch})`),
              ...(checkouts.some((c) => c.own) ? [WORKER_CHECKOUT_RULES] : []),
            ].join('\n'),
          ),
        ]
      : []),
    ...(folders.some((f) => f.unborn)
      ? [core('Git folders without commits', [NO_COMMITS_RULES, ...folders.flatMap((f) => (f.unborn ? [`- ${f.path}`] : []))].join('\n'))]
      : []),
    ...(folders.some((f) => f.repo && !f.blocked)
      ? [core('Git folders edited in place', [IN_PLACE_RULES, ...folders.flatMap((f) => (f.repo && !f.blocked ? [`- ${f.path}`] : []))].join('\n'))]
      : []),
    ...(plainFolders.length ? [core('Folder modes', [FOLDER_RULES, ...folderLines(plainFolders)].join('\n'))] : []),
    ...(parts.missingFolders?.length ? [core('Folders not found', missingFolderRules(parts.missingFolders))] : []),
    // Every engine's replies are read in Kothar, which links files and shows images from the chat's folders.
    core('Showing files', FILE_RULES),
    core('Stopping processes', PROCESS_RULES),
    ...(workDir !== undefined ? [core('Starting Chrome yourself', BROWSER_LAUNCH_RULES)] : []),
    ...(toolbox ? [{ ...core('What you can use', toolbox), settings: corePromptLink('combine') }] : []),
    ...extensions.map((text, i) => from(ids[i], 'Instructions', text)),
    ...(workers !== undefined
      ? [{ ...core('Subagents: when to start subagents', workers), settings: `${WORKERS_PROMPT.page}#prompt-${WORKERS_PROMPT.page}-${WORKERS_PROMPT.id}` }]
      : []),
    ...memory.map((text) => from(parts.sources?.memory, 'How to read the memory', text)),
    ...(worker ? [core('When your turn ends', WORKER_END_RULES)] : []),
    ...(parentView ? [core("Parent chat's memory at launch", `Your parent chat's memory when it started you:\n\n${parentView}`)] : []),
    ...contextSectionsOf(items, parts.blocks ?? []),
  ]
}

const CONTEXT_LABELS: Record<ContextItem['section'], string> = { agents: 'Instructions file', folders: 'Folder', files: 'File' }

// Extensions' blocks among the items: 'after-agents' ones right after the last instructions file (the global AGENTS.md
// and those linked from other apps), before the space's folders and files, or with none, before every item;
// 'before-agents' ones before every item.
const contextSectionsOf = (items: ContextItem[], blocks: ContextBlock[]): InstructionSection[] => {
  let after = -1
  items.forEach((item, i) => {
    if (item.section === 'agents') after = i
  })
  const sectionsOf = (list: ContextItem[]) =>
    contextPartsOf(list).map(({ path, label, text }) => ({ source: 'context' as const, label: `${label}: ${path}`, text }))
  const blockSections = (place: ContextBlock['place']) =>
    blocks
      .filter((block) => block.place === place)
      .map(({ extension, title, text, counted }): InstructionSection => ({ source: 'extension', label: title, text, extension, block: { title, counted } }))
  return [...blockSections('before-agents'), ...sectionsOf(items.slice(0, after + 1)), ...blockSections('after-agents'), ...sectionsOf(items.slice(after + 1))]
}

export const buildInstructions = (parts: InstructionParts) =>
  instructionSections(parts)
    .map((section) => section.text)
    .join('\n\n')
