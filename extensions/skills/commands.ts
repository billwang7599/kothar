// Claude Code slash commands brought over by Import from your setup, as skills of Kothar's own (copies: a command is a
// single Markdown file, not a skill folder, so it can't be linked live). The skill is named after the command, so it
// shows in the message box's / menu under the same name, and agents on every engine can use it.
//
// $ARGUMENTS: in Claude Code, what the user typed after /name replaces $ARGUMENTS ($1, $2… for its words) before the
// model sees the prompt. Kothar doesn't rewrite a skill's text, and a skill is read by the agent when a message asks for
// it, so the body is kept word for word and a short note above it tells the agent what those placeholders mean: the
// details the user gave with their request, or ask for them if none were given. The argument-hint, if any, says what's
// expected. Claude Code's own extras get one line each when the command uses them: a line starting with ! (a shell
// command it ran first, whose output the prompt used) and @path (a file it pasted in).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { SetupImportCommand } from '@kothar/extension-api'

const ARGUMENTS = /\$ARGUMENTS|\$[1-9]/
const SHELL_LINES = /^!\s*`?[^\n]+/m
const FILE_REFS = /(?:^|\s)@[\w.~/-]+/

/** The skill's instructions for a command: a note on how it was used in Claude Code, then its prompt as it was. */
export function commandSkillBody(command: Pick<SetupImportCommand, 'name' | 'body' | 'argumentHint' | 'app'>): string {
  const notes = [`This was the ${command.app ?? 'Claude Code'} command /${command.name}, copied into Kothar as a skill. The user runs it by asking for it by name and may add details.`]
  if (ARGUMENTS.test(command.body)) {
    const expected = command.argumentHint ? ` (expected: ${command.argumentHint})` : ''
    notes.push(
      `Where the text says $ARGUMENTS, use the details the user gave with their request${expected}; $1, $2 and so on are the first, second and later of them. If they gave none and the task needs them, ask.`,
    )
  }
  if (SHELL_LINES.test(command.body)) notes.push('A line starting with ! is a shell command Claude Code ran first, so the text could use its output: run it yourself first.')
  if (FILE_REFS.test(command.body)) notes.push('@path names a file to read.')
  return `${notes.join(' ')}\n\n${command.body.trim()}\n`
}

// Cursor's own commands: a Markdown file each in ~/.cursor/commands, named after the file, with no front matter of
// their own. At most this many, each read only up to this size.
const MAX_CURSOR_COMMANDS = 100
const MAX_CURSOR_COMMAND_BYTES = 256_000

/** Cursor's commands in this home folder, for Import from your setup; none without the folder. */
export function cursorCommands(home: string): SetupImportCommand[] {
  const dir = join(home, '.cursor', 'commands')
  let names: string[]
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.md')).sort().slice(0, MAX_CURSOR_COMMANDS)
  } catch {
    return []
  }
  return names.flatMap((name): SetupImportCommand[] => {
    const file = join(dir, name)
    try {
      if (statSync(file).size > MAX_CURSOR_COMMAND_BYTES) return []
      const body = readFileSync(file, 'utf8').trim()
      const command = name.slice(0, -3)
      const first = body.split('\n').map((line) => line.replace(/^#+\s*/, '').trim()).find(Boolean)
      return [{ name: command, file, description: (first ?? `The ${command} command`).slice(0, 300), body, app: 'Cursor' }]
    } catch {
      return []
    }
  })
}
