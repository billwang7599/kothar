import { expect, test } from 'vitest'
import { VFile as Real } from 'vfile'
import { VFile } from './vfile.ts'

// What unified and the markdown plugins ask of a vfile, the same from the stand-in as from the real one.
test.each(['', 'Hello **there**\n\n$x^2$', 'é🙂'])('holds text as the real vfile does: %j', (text) => {
  expect(String(new VFile(text))).toBe(String(new Real(text)))
})

test('is told from plain text the way unified does, holds nothing for nothing, and takes a formula’s complaint', () => {
  const file = new VFile()
  expect('message' in file && 'messages' in file).toBe(true)
  expect(String(file)).toBe(String(new Real()))
  file.message('Could not render math with KaTeX')
  expect(file.messages).toHaveLength(1)
})
