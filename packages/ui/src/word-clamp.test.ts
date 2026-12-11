import { expect, test } from 'vitest'
import { fitWords } from './word-clamp.tsx'

// A row 20 characters wide.
const fits = (s: string) => s.length <= 20

test('text that fits stays whole', () => {
  expect(fitWords('give me the cd', fits)).toBe('give me the cd')
})

test('long text is cut after the last whole word that fits with …, never mid-word', () => {
  expect(fitWords('does the engines have a text to speech model', fits)).toBe('does the engines…')
  expect(fitWords('The engines can’t speak. Claude Code', fits)).toBe('The engines can’t…')
})

test('punctuation before the … goes', () => {
  expect(fitWords('Yes, worth it, really. More words here', (s) => s.length <= 6)).toBe('Yes…')
})

test('a first word too long for the row keeps … after it alone', () => {
  expect(fitWords('supercalifragilisticexpialidocious and more', fits)).toBe('supercalifragilisticexpialidocious…')
})
