import { expect, it } from 'vitest'
import { reaches } from './reach.ts'

it("reaches a chat's own workers, and for a chat that sees all, every other chat but others' workers", () => {
  const home = { id: 'main' }
  const lead = { id: 'a' }
  const other = { id: 'b' }
  const mine = { id: 'w1', worker: true, parentId: 'a' }
  const homes = { id: 'w2', worker: true, parentId: 'main' }
  expect(reaches(lead, mine, false)).toBe(true)
  expect(reaches(lead, other, false)).toBe(false)
  expect(reaches(lead, homes, false)).toBe(false)
  expect(reaches(lead, lead, false)).toBe(false)
  expect(reaches(home, lead, true)).toBe(true)
  expect(reaches(home, homes, true)).toBe(true)
  expect(reaches(home, mine, true)).toBe(false)
  expect(reaches(home, home, true)).toBe(false)
})

it('with spaces seeing each other, a space also reaches every other space, but no subagent of theirs and no extension chat', () => {
  const home = { id: 'main', extension: 'home' }
  const lead = { id: 'a' }
  const other = { id: 'b' }
  const mine = { id: 'w1', worker: true, parentId: 'a' }
  const theirs = { id: 'w2', worker: true, parentId: 'b' }
  expect(reaches(lead, other, false, true)).toBe(true)
  expect(reaches(lead, mine, false, true)).toBe(true)
  expect(reaches(lead, theirs, false, true)).toBe(false)
  expect(reaches(lead, home, false, true)).toBe(false)
  expect(reaches(lead, lead, false, true)).toBe(false)
  // A subagent keeps today's rule: only its own subagents.
  expect(reaches(mine, other, false, true)).toBe(false)
  expect(reaches(mine, lead, false, true)).toBe(false)
  // Off, exactly as before.
  expect(reaches(lead, other, false, false)).toBe(false)
  expect(reaches(home, lead, true, false)).toBe(true)
  expect(reaches(home, theirs, true, true)).toBe(false)
})
