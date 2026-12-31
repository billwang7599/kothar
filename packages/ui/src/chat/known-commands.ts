// The slash commands people type every day in other coding agents (Claude Code, Codex, Cursor, Gemini CLI), and what
// each does in Kothar, so muscle memory lands somewhere instead of reaching the model as text. Typing two or more
// letters of one in the message box lists it in the `/` menu, under the skills, with Kothar's way as its line; picking
// it, or sending it by itself, does that thing and never sends the command. Commands Kothar has no need of (/clear,
// /compact) say why and empty the box. A skill of the same name always wins.
// The chat's modes with a command of their own (Plan first's /plan, ExtensionComposerToggle.command) are listed as soon
// as / is typed: `/plan` turns the mode on, and with a message after it sends the message in the mode. Any other command with
// words after it is a message like any other, and goes as typed.
import type { RefObject } from 'react'
import type { ComposerToggleInfo } from '@kothar/core/shared'
import { pickedOf } from '../drafts.ts'
import type { OpenSettingsLink } from '../extension-links.ts'
import { openPermissionMenu } from '../panel-tab.ts'
import { runShortcut } from '../shortcuts.ts'
import type { ChatView, modelMenu } from '../state.ts'
import type { SlashSkill } from './slash-skills.tsx'
import { openFoldersPanel } from './space-folders.tsx'

// model, permissions: the message box's own chips. mode: one of the chat's modes. usage: sends /usage. folders: the space's folders.
// settings: a page of Settings (page). keys: one of the app's shortcuts (page is its id). fill: puts a prompt in the box
// to read and send. none: nothing to do.
export type KnownAction = 'model' | 'permissions' | 'mode' | 'usage' | 'folders' | 'settings' | 'keys' | 'fill' | 'none'
export type KnownCommand = { name: string; description: string; action: KnownAction; page?: string; prompt?: string; mode?: ComposerToggleInfo }

const PERMISSIONS = { description: 'Choose what agents may do without asking', action: 'permissions' } as const
const USAGE = { description: 'What you’ve used', action: 'usage' } as const
const FOLDERS = { description: 'This space’s folders, and adding one', action: 'folders' } as const
const ACCOUNTS = { description: 'Engines and their accounts, in Settings', action: 'settings', page: 'engines' } as const
const SETTINGS = { description: 'Settings', action: 'keys', page: 'settings' } as const
const TOOLS = { description: 'Tools and context, in Settings', action: 'settings', page: 'tools' } as const
const BUG = { description: 'Report a bug in Kothar', action: 'keys', page: 'reportBug' } as const
const START_NEW = { description: 'Not needed: a chat never fills up', action: 'none' } as const

// In the order they're listed.
export const KNOWN_COMMANDS: readonly KnownCommand[] = [
  { name: 'model', description: 'Pick the model', action: 'model' },
  { name: 'permissions', ...PERMISSIONS },
  { name: 'approvals', ...PERMISSIONS },
  { name: 'cost', ...USAGE },
  { name: 'stats', ...USAGE },
  { name: 'resume', description: 'Find an earlier chat', action: 'keys', page: 'search' },
  { name: 'mcp', description: 'Your MCP servers, in Settings', action: 'settings', page: 'mcp-servers' },
  { name: 'memory', description: 'What Kothar remembers, in Settings', action: 'settings', page: 'memory' },
  { name: 'skills', description: 'Your skills, in Settings', action: 'settings', page: 'skills' },
  { name: 'login', ...ACCOUNTS },
  { name: 'logout', ...ACCOUNTS },
  { name: 'status', ...ACCOUNTS },
  { name: 'add-dir', ...FOLDERS },
  { name: 'directory', ...FOLDERS },
  { name: 'context', ...TOOLS },
  { name: 'tools', ...TOOLS },
  { name: 'config', ...SETTINGS },
  { name: 'settings', ...SETTINGS },
  { name: 'theme', description: 'Appearance, in Settings', action: 'settings', page: 'appearance' },
  { name: 'help', description: 'Keyboard shortcuts', action: 'keys', page: 'shortcuts' },
  { name: 'bug', ...BUG },
  { name: 'feedback', ...BUG },
  {
    name: 'init',
    description: 'Ask for an AGENTS.md for this folder',
    action: 'fill',
    prompt: 'Look through this folder and write an AGENTS.md for agents working here: how to build, test and run it, how it is laid out, and its conventions. Keep it short.',
  },
  {
    name: 'review',
    description: 'Ask for a review of the changes',
    action: 'fill',
    prompt: 'Review the uncommitted changes in this folder: bugs first, then risks, then anything unclear. Don’t change anything.',
  },
  { name: 'clear', ...START_NEW },
  { name: 'new', ...START_NEW },
  { name: 'compact', description: 'Not needed: Kothar does this for you', action: 'none' },
]

/** What the message box hands its commands: what's there to tell whether each can run, and its ways to do it. */
export type KnownBox = {
  chat: Pick<ChatView, 'parentId' | 'extension'>
  menu: Pick<ReturnType<typeof modelMenu>, 'value'>
  canChange: boolean
  /** The chat's modes; absent while they aren't this chat's yet. */
  toggles?: readonly ComposerToggleInfo[]
  /** Whether the permission chip is there. */
  permissions: boolean
  put: (next: { value: string; caret: number }) => void
  box: RefObject<HTMLTextAreaElement | null>
  setMode: (mode: ComposerToggleInfo, on: boolean) => void
  /** Sends /usage; absent while files are attached, which would go with it. */
  usage?: () => unknown
  settings?: OpenSettingsLink
}

/** A known command as a `/` menu row. */
export type KnownRow = SlashSkill & { known: KnownCommand }

/** What the box sends: its text, and the modes it goes in when they aren't the ones picked (as QueuedMessage.modes). */
export type Sending = { text: string; modes?: string[] }

const modesOf = (at: Pick<KnownBox, 'toggles'>): KnownCommand[] =>
  (at.toggles ?? []).flatMap((mode) => (mode.command ? [{ name: mode.command, description: `${mode.label}, for your next message`, action: 'mode', mode }] : []))

/** What a command does in this box, or undefined when it has nothing to do here: then it isn't listed, and is only text. */
export function knownHere(command: KnownCommand, at: KnownBox): KnownCommand | undefined {
  const { action } = command
  if (action === 'model') {
    if (!at.menu.value) return undefined
    return at.canChange ? command : { ...command, description: 'You can switch when this reply ends', action: 'none' }
  }
  if (action === 'permissions' && !at.permissions) return at.settings && { ...command, action: 'settings', page: 'permissions' }
  if (action === 'usage' && !at.usage) return at.settings && { ...command, action: 'settings', page: 'usage' }
  if (action === 'folders' && (at.chat.parentId || at.chat.extension)) return undefined
  if (action === 'settings' && !at.settings) return undefined
  return command
}

/** The commands to list for what's typed after `/`: the chat's modes, and from two letters the rest, those starting with it. */
export function knownRows(query: string, skills: readonly SlashSkill[], at: KnownBox): KnownRow[] {
  const commands = [...modesOf(at), ...(query.length < 2 ? [] : KNOWN_COMMANDS)]
  return commands.filter((c) => c.name.startsWith(query) && !skills.some((s) => s.name === c.name)).flatMap((c) => {
    const known = knownHere(c, at)
    return known ? [{ name: known.name, description: known.description, known }] : []
  })
}

/** Does Kothar's thing for a command, which is never sent as text. */
export function runKnown({ action, page, mode, prompt = '' }: KnownCommand, at: KnownBox) {
  at.put({ value: prompt, caret: prompt.length })
  if (action === 'model') {
    const chip = at.box.current?.closest('[data-composer]')?.querySelector<HTMLElement>('[data-composer-right] button[aria-label="Model"]')
    // Opens as its own keys do, with focus on it.
    chip?.focus()
    chip?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  } else if (action === 'permissions') openPermissionMenu()
  else if (mode) at.setMode(mode, true)
  else if (action === 'usage') at.usage?.()
  else if (action === 'folders') openFoldersPanel()
  else if (action === 'settings') at.settings?.(page!)
  else if (action === 'keys') runShortcut(page!)
}

/**
 * What to send for a text that starts with `/`: itself, unless it's a command by itself (run here, so there's nothing to
 * send: undefined) or `/plan fix the login page`, which sends the rest in Plan (modes). The box keeps a /plan until the
 * chat's modes are in (composer.tsx).
 */
export function toSend(text: string, skills: readonly SlashSkill[], at: KnownBox): Sending | undefined {
  const [, name, rest] = /^\/([a-z0-9-]+)(?:\s+(\S[\s\S]*))?\s*$/.exec(text) ?? []
  const command = [...modesOf(at), ...KNOWN_COMMANDS].find((c) => c.name === name)
  if (!command || skills.some((s) => s.name === name)) return { text }
  const known = knownHere(command, at)
  if (!known) return { text }
  if (!rest) {
    runKnown(known, at)
    return undefined
  }
  return known.mode ? { text: rest.trimEnd(), modes: pickedOf([{ ...known.mode, on: true }]) } : { text }
}
