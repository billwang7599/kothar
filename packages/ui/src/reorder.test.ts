import { expect, test } from 'vitest'
import { landing, moveKey, movedTo, slide } from './reorder.ts'

test('moving a key up, down, and past either end', () => {
  const keys = ['a', 'b', 'c', 'd']
  expect(moveKey(keys, 'c', 0)).toEqual(['c', 'a', 'b', 'd'])
  expect(moveKey(keys, 'a', 2)).toEqual(['b', 'c', 'a', 'd'])
  expect(moveKey(keys, 'a', -3)).toEqual(keys)
  expect(moveKey(keys, 'd', 9)).toEqual(keys)
  expect(moveKey(keys, 'x', 1)).toEqual(keys)
})

test('a dragged row lands where its middle passes the others’ middles', () => {
  // Four rows 30 px tall, touching.
  const tops = [0, 30, 60, 90]
  const heights = [30, 30, 30, 30]
  expect(landing(tops, heights, 0, 0)).toBe(0)
  expect(landing(tops, heights, 0, 29)).toBe(0)
  expect(landing(tops, heights, 0, 31)).toBe(1)
  expect(landing(tops, heights, 0, 200)).toBe(3)
  expect(landing(tops, heights, 3, -46)).toBe(2)
  expect(landing(tops, heights, 3, -61)).toBe(1)
  expect(landing(tops, heights, 3, -500)).toBe(0)
})

test('the rows between where a row was and where it hovers slide one row’s room the other way', () => {
  expect([0, 1, 2, 3].map((i) => slide(i, 0, 2, 30))).toEqual([0, -30, -30, 0])
  expect([0, 1, 2, 3].map((i) => slide(i, 3, 1, 30))).toEqual([0, 30, 30, 0])
  expect([0, 1, 2, 3].map((i) => slide(i, 1, 1, 30))).toEqual([0, 0, 0, 0])
  expect(movedTo(2, 5)).toBe('Moved to 2 of 5')
})
