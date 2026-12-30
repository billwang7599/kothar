// The skill an agent asks to save (create_skill): checked and settled before the user is asked, so what the card shows is
// what's saved. Every space gets it from its next message, so a web page an agent read could otherwise steer them all.
import type { ExtensionPermissionRequest } from '@kothar/extension-api'
import { parseSkill, skillId, skillText } from './skill-md.ts'

type AskedSkill = { name?: unknown; description?: unknown; body?: unknown }
type PlannedSkill = { id: string; description: string; body: string }

/**
 * Characters nobody would see on the card but an agent would read: control characters (but for tabs and line breaks), and
 * the block of invisible tags and variation selectors. Those that only turn text around are shown there by their code.
 */
const UNSEEN = /[^\P{Cc}\t\n\r]|[\u{E0000}-\u{E0FFF}]/u

/** The skill as agents would read it once saved. Throws, in words for the agent, if it can't be saved like that. */
export function plannedSkill(asked: AskedSkill): PlannedSkill {
  const given = { name: String(asked.name ?? ''), description: String(asked.description ?? ''), body: String(asked.body ?? '') }
  const id = skillId(given.name)
  if (!id) throw new Error('A skill needs a name with letters or digits')
  if (UNSEEN.test(given.description + given.body)) {
    throw new Error('The skill has invisible characters the user couldn’t check, so it can’t be saved. Write it without them.')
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
