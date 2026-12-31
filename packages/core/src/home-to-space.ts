// The Home chat of 0.6.3 and before (id `main`, owned by the home extension) as an ordinary space, General. Its id, log,
// memory, permissions and folder stay as they were.
//
// It's done as the chat is read (chat-store.ts readChat), so a chat.json that can't be written leaves the files as they
// were and the chat still opens. There's no "done" mark: 0.6.3 takes the chat back as Home when it runs again, and what
// makes it Home is what this looks for. What 0.6.3 would drop, it keeps for later without reading it (AS_SPACE).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Settings } from './settings-type.ts'
import { FIRST_SPACE_ID, type ChatInfo } from './shared.ts'
import { isRecord, messageOf, writeFileAtomic } from './util.ts'

export const FIRST_SPACE_NAME = 'General'
/** What it's called beside a space of the user's own that has that name. */
export const FIRST_SPACE_OTHER_NAME = 'Home chat'

/** Where the Home chat worked, in the work folder. General stays there. */
export const OLD_HOME_FOLDER = 'home'

type Raw = Record<string, unknown>
/** What another chat on disk says of itself, as far as it matters here. */
export type OtherChat = { name?: string; extension?: string; parentId?: string; archived?: boolean }

// Beside General's info in chat.json: what 0.6.3 writes over with Home's own.
const AS_SPACE = 'asSpace'

/** Whether this is Home as 0.6.3 leaves it. One whose chat.json is missing beside its log is too: 0.6.3 would open it. */
export const isOldHome = (dir: string, id: string, raw: Raw) =>
  id === FIRST_SPACE_ID && (raw.extension === 'home' || (raw.createdAt === undefined && existsSync(join(dir, 'log.jsonl')) && !existsSync(join(dir, 'chat.json'))))

/** What's written to General's chat.json: its info, and what a return to 0.6.3 would lose of it. */
export const withKept = (info: ChatInfo): object =>
  info.id === FIRST_SPACE_ID && !info.extension ? { ...info, [AS_SPACE]: { name: info.name, folders: info.folders, files: info.files } } : info

export const withoutKept = ({ [AS_SPACE]: _, ...raw }: Raw): Raw => raw

const strings = (list: unknown) => (Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [])

/**
 * Home's chat.json as General's. upgrade says what's still to do once it's open (carryRole, and its place at the top):
 * saved with it, so a quit in between leaves it to the next start.
 */
export function homeAsSpace(raw: Raw, { others, workFolder, roleEdited }: { others: readonly OtherChat[]; workFolder?: string; roleEdited: boolean }): Raw {
  const { extension: _, [AS_SPACE]: saved, ...rest } = raw
  // It was a space before 0.6.3 ran again: called what the user called it then.
  const before = isRecord(saved) ? saved : {}
  const spaces = others.filter((o) => !o.extension && o.parentId === undefined)
  const kept = typeof before.name === 'string' && before.name.trim() ? before.name : FIRST_SPACE_NAME
  const taken = kept === FIRST_SPACE_NAME && spaces.some((o) => o.name?.trim().toLowerCase() === FIRST_SPACE_NAME.toLowerCase())
  const upgrade = { ...(roleEdited && { role: true }), ...(raw.order === undefined && { top: true }) }
  return {
    ...rest,
    name: taken ? FIRST_SPACE_OTHER_NAME : kept,
    folders: strings(before.folders),
    files: strings(before.files),
    // 0.6.3 can't unarchive Home, and could archive every space beside it.
    archived: raw.archived === true && spaces.some((o) => !o.archived),
    // Where it has worked so far. Other extensions' chats worked there too.
    ...(raw.workDir === undefined && workFolder !== undefined && { workDir: join(workFolder, OLD_HOME_FOLDER) }),
    ...(others.some((o) => o.extension) && { workDirShared: true }),
    ...(Object.keys(upgrade).length > 0 && { upgrade }),
  }
}

// --- the role ---

const SPACE_RULES = 'AGENTS.md'
// Where the memory extension leaves an AGENTS.md it has made into learned rules.
const SPACE_RULES_KEPT = /^AGENTS\.migrated.*\.md$/

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const sentencesOf = (line: string) => line.split(/(?<=[.!?])\s+/).map(oneLine).filter(Boolean)

/** The user's edit of Home's role, if there is one. */
export const editedRole = (settings: Pick<Settings, 'prompts'>) => {
  const edit = settings.prompts?.home?.role
  return typeof edit?.text === 'string' && typeof edit.base === 'string' && edit.text.trim() ? edit : undefined
}

/**
 * Puts what the user wrote into Home's role in the chat's AGENTS.md, which the memory extension makes into its learned
 * rules. Only what isn't from the role Kothar came with, and never twice: not what an earlier upgrade put there, even if
 * the user has since deleted the rule. The edit stays in Settings for 0.6.3. Throws when a file can't be read or written.
 */
export function carryRole(dir: string, { text, base }: { text: string; base: string }) {
  const file = join(dir, SPACE_RULES)
  const now = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const kept = readdirSync(dir).filter((name) => SPACE_RULES_KEPT.test(name)).map((name) => readFileSync(join(dir, name), 'utf8'))
  const known = new Set([base, now, ...kept].flatMap((it) => it.split('\n')).flatMap(sentencesOf))
  const lines = text
    .split('\n')
    .map((line) => sentencesOf(line).filter((sentence) => !known.has(sentence)).join(' '))
    .filter(Boolean)
  if (lines.length) writeFileAtomic(file, `${now.trim() ? `${now.trimEnd()}\n` : ''}${lines.join('\n')}\n`)
}

export const roleNotCarried = (name: string, error: unknown) =>
  `Kothar couldn't move your edited Home instructions into ${name}: ${messageOf(error)} They're still in settings.json, and it tries again at the next start.`

/** Whether the garage holds no chat yet: no chat folder with anything in it, but for a first space cut off as it was made. */
export const noChatsYet = (chatsDir: string) =>
  !readdirSync(chatsDir, { withFileTypes: true }).some((entry) => {
    if (!entry.isDirectory()) return false
    const inside = readdirSync(join(chatsDir, entry.name))
    return entry.name === FIRST_SPACE_ID ? inside.includes('chat.json') || inside.includes('log.jsonl') : inside.length > 0
  })
