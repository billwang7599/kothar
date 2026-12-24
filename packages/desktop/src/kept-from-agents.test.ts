import { expect, test } from 'vitest'
import { keptFromAgents } from './kept-from-agents.ts'

test("the app's own folder is kept from every agent: the window's storage, and whatever else the shell keeps there", () => {
  expect(keptFromAgents('/Users/me/Library/Application Support/Kothar Desktop', '/Users/me')).toEqual([
    '/Users/me/Library/Application Support/Kothar Desktop',
  ])
})

test('unless KOTHAR_USER_DATA points it at the home folder or above, which agents must read', () => {
  expect(keptFromAgents('/Users/me', '/Users/me')).toEqual([])
  expect(keptFromAgents('/Users/me/', '/Users/me')).toEqual([])
  expect(keptFromAgents('/Users', '/Users/me')).toEqual([])
  expect(keptFromAgents('/', '/Users/me')).toEqual([])
  expect(keptFromAgents('/Users/meme', '/Users/me')).toEqual(['/Users/meme'])
})
