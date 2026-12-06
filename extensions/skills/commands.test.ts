// Claude Code commands as skills: the note above the prompt says what $ARGUMENTS, ! lines and @files meant there.
import { expect, it } from 'vitest'
import { commandSkillBody } from './commands.ts'

it('keeps the prompt word for word under a note on how it was used', () => {
  expect(commandSkillBody({ name: 'tidy', body: 'Tidy the imports.' })).toBe(
    'This was the Claude Code command /tidy, copied into Kothar as a skill. The user runs it by asking for it by name and may add details.\n\nTidy the imports.\n',
  )
})

it('explains $ARGUMENTS and $1 with the argument hint, and Claude Code’s ! and @ extras', () => {
  const body = commandSkillBody({ name: 'review-pr', argumentHint: '[pr number]', body: '!`gh pr diff $1`\nReview $ARGUMENTS against @docs/style.md' })
  expect(body).toContain('Where the text says $ARGUMENTS, use the details the user gave with their request (expected: [pr number]); $1, $2')
  expect(body).toContain('If they gave none and the task needs them, ask.')
  expect(body).toContain('A line starting with ! is a shell command')
  expect(body).toContain('@path names a file to read.')
  expect(body.endsWith('!`gh pr diff $1`\nReview $ARGUMENTS against @docs/style.md\n')).toBe(true)
})

it('leaves the $ARGUMENTS note out when the command takes none', () => {
  expect(commandSkillBody({ name: 'x', body: 'Summarize the week.' })).not.toContain('$ARGUMENTS')
})
