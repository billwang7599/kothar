import { expect, it } from 'vitest'
import { stoppedByError } from './stopped-by-error.ts'

it('says plainly that Kothar stopped, that chats are saved, and why in one line', () => {
  const { message, detail, buttons } = stoppedByError(new TypeError('x is not a function\nmore'))
  expect(message).toBe('Kothar ran into a problem and stopped')
  expect(detail).toBe('Your chats are saved. Anything still running was stopped.\n\nTypeError: x is not a function')
  expect(buttons).toEqual(['Open Again', 'Quit'])
})

it('shows no key, and no wall of text', () => {
  expect(stoppedByError(new Error('ws://127.0.0.1/#token-123 failed'), ['token-123']).detail).not.toContain('token-123')
  expect(stoppedByError(new Error('x'.repeat(5000))).detail.length).toBeLessThan(300)
})
