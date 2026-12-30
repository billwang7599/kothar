// The skill an agent asks to save (create_skill): checked and settled before the user is asked, so what the card shows is
// what's saved. Every space gets it from its next message, so a web page an agent read could otherwise steer them all.
import type { ExtensionPermissionRequest } from '@kothar/extension-api'
import { parseSkill, skillId, skillText } from './skill-md.ts'

type AskedSkill = { name?: unknown; description?: unknown; body?: unknown }
type PlannedSkill = { id: string; description: string; body: string }

/**
 * Characters that leave nothing to see but an agent would read, so text could hide in them: what Unicode says to draw
 * as nothing, controls (but for tabs and line breaks), and a few that draw blank. The ones that only turn text around
 * are left out, as the card shows those by their code (TURNS in the UI's permission.tsx).
 */
const UNSEEN =
  /[[\u{16FE4}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Zl}\p{Zp}\u2800\uFFF9-\uFFFC\u{13430}-\u{1343F}\u{13441}\u{13442}\u{1D159}]--[\t\n\r\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]]/gv

/**
 * Where ordinary writing needs some of those: inside a standard emoji, and one joiner (U+200C or U+200D) after a letter
 * of a script that shapes its letters with them, such as Persian or Hindi.
 */
const NEEDED =
  /\p{RGI_Emoji}|(?<=[[\p{L}\p{M}]&&[\p{scx=Arab}\p{scx=Syrc}\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}\p{scx=Sinh}\p{scx=Mymr}\p{scx=Khmr}]])[\u200C\u200D](?![\u200C\u200D])/gv

/** The codes of the characters in `text` the user couldn't see, each once: "U+200B". */
function unseenIn(text: string): string[] {
  const found = text.replace(NEEDED, ' ').match(UNSEEN) ?? []
  return [...new Set(found)].map((char) => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)
}

/** The skill as agents would read it once saved. Throws, in words for the agent, if it can't be saved like that. */
export function plannedSkill(asked: AskedSkill): PlannedSkill {
  // A byte order mark at the start is only left over from a file.
  const text = (value: unknown) => String(value ?? '').replace(/^\uFEFF/, '')
  const given = { name: text(asked.name), description: text(asked.description), body: text(asked.body) }
  const id = skillId(given.name)
  if (!id) throw new Error('A skill needs a name with letters or digits')
  const unseen = unseenIn(`${given.description}\n${given.body}`)
  if (unseen.length) {
    throw new Error(`The skill has invisible characters the user couldn’t check (${unseen.join(', ')}), so it can’t be saved. Write it without them.`)
  }
  const saved = parseSkill(skillText(id, given.description, given.body))
  if ('error' in saved) throw new Error(`The skill can't be saved: ${saved.error}`)
  return { id, description: saved.description, body: saved.body.trim() }
}

/** The card: the instructions last, whole, so nothing written in them can pass for Kothar's own words above. */
export const skillAsk = ({ id, description, body }: PlannedSkill): ExtensionPermissionRequest => ({
  name: `Save the skill "${id}"`,
  summary: [
    'Every space will see it from its next message, and agents follow its instructions when a task fits.',
    `When to use it:\n${description}`,
    body ? `Instructions:\n${body}` : 'No instructions.',
  ].join('\n\n'),
  kind: 'other',
  input: { name: id, description, body },
  buttons: { allow: 'Save skill', deny: 'Don’t save' },
})
