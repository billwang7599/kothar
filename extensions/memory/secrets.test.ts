// Memory's check for keys: the same cases the core's copy passes (packages/core/src/secret-cases.ts), what redact
// leaves of them, and more ordinary sentences, since a false match loses something the user said.
import { describe, expect, it } from 'vitest'
import { NOT_SECRET_CASES, SECRET_CASES } from '@kothar/core/secret-cases'
import { cleanLine } from './learned.ts'
import { looksSecret, redact } from './secrets.ts'

// Stricter than the core's copy, which only drops lines of a pasted answer: words after "bearer", and types in JSON.
const SENTENCES = [
  'Prefer bearer authentication/authorization over cookies',
  'Put the Bearer authenticationMiddleware before the routes',
  'The login reply is {"token": string, "user": User}',
  'Type it as { "secret": undefined } when it is missing',
]

describe('what looks like a key', () => {
  it.each(SECRET_CASES)('sees and takes out the key in: %s', (line, secret) => {
    expect(looksSecret(line)).toBe(true)
    expect(cleanLine(line, [], 0)).toBeUndefined()
    expect(redact(line)).not.toContain(secret)
    expect(redact(line)).toContain('[secret]')
  })

  it.each([...NOT_SECRET_CASES, ...SENTENCES])('leaves as it is: %s', (line) => {
    expect(looksSecret(line)).toBe(false)
    expect(redact(line)).toBe(line)
  })
})
