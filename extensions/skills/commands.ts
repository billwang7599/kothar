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
import type { SetupImportCommand } from '@kothar/extension-api'

const ARGUMENTS = /\$ARGUMENTS|\$[1-9]/
const SHELL_LINES = /^!\s*`?[^\n]+/m
const FILE_REFS = /(?:^|\s)@[\w.~/-]+/

/** The skill's instructions for a command: a note on how it was used in Claude Code, then its prompt as it was. */
export function commandSkillBody(command: Pick<SetupImportCommand, 'name' | 'body' | 'argumentHint'>): string {
  const notes = [`This was the Claude Code command /${command.name}, copied into Kothar as a skill. The user runs it by asking for it by name and may add details.`]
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
