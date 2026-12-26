import { describe, expect, it } from 'vitest'
import { withFolders, withSchema } from './session-inputs.ts'

describe('what every engine is given in the same words', () => {
  it('lists the other folders after the instructions, and either alone', () => {
    const folders = 'You can also work in these folders:\n- /a\n- /b c'
    expect(withFolders('Be brief.', ['/a', '/b c'])).toBe(`Be brief.\n\n${folders}`)
    expect(withFolders('', ['/a', '/b c'])).toBe(folders)
    expect(withFolders('Be brief.', [])).toBe('Be brief.')
    expect(withFolders('', [])).toBe('')
  })

  it('asks for JSON only when there is a schema', () => {
    expect(withSchema('Sum up.', undefined)).toBe('Sum up.')
    expect(withSchema('Sum up.', { type: 'object' })).toBe('Sum up.\n\nReply with only JSON that matches this JSON Schema:\n{"type":"object"}')
  })
})
