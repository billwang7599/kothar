import { describe, expect, it } from 'vitest'
import type { LoginEvent } from '../shared.ts'
import { watchLogin } from './browser-login.ts'
import { fakeProc } from './test-machine.ts'

function watched() {
  const fake = fakeProc()
  const events: LoginEvent[] = []
  watchLogin(fake.proc, (event) => events.push(event), {
    name: 'Test engine',
    linkIn(output) {
      const url = output.match(/https:\/\/\S+(?=\s)/)?.[0]
      return url ? { url, noCode: true } : undefined
    },
    errorIn: (text) => text.match(/Failed:.*/)?.[0],
  })
  return { ...fake, events }
}

const LINK = { type: 'url', url: 'https://sign.in/a', noCode: true }

describe('watchLogin', () => {
  it('passes on a link split across chunks, once, then the sign-in', () => {
    const s = watched()
    s.stdout('Visit https://sign')
    expect(s.events).toEqual([])
    s.stdout('.in/a\n')
    s.stdout('or https://sign.in/b\n')
    expect(s.events).toEqual([LINK])
    s.exit(0)
    expect(s.events).toEqual([LINK, { type: 'done' }])
  })

  it('leaves the process to the adapter', () => {
    const s = watched()
    s.stdout('https://sign.in/a\n')
    s.exit(0)
    expect(s.written).toEqual([])
    expect(s.ended).toEqual([])
  })

  it("gives the engine's reason for a failure, from its output or its errors, without terminal codes", () => {
    const out = watched()
    out.stdout('\x1b[31mFailed: \x1b[1mcode refused\x1b[0m\n')
    out.exit(1)
    expect(out.events).toEqual([{ type: 'failed', error: 'Failed: code refused' }])
    const err = watched()
    err.exit(1, 'Failed: no network')
    expect(err.events).toEqual([{ type: 'failed', error: 'Failed: no network' }])
  })

  it('asks to try again when the engine gave no reason, a signal included', () => {
    const code = watched()
    code.exit(2, 'whatever')
    expect(code.events).toEqual([{ type: 'failed', error: 'Couldn’t sign in to Test engine. Try again.' }])
    const killed = watched()
    killed.exit(null)
    expect(killed.events).toEqual([{ type: 'failed', error: 'Couldn’t sign in to Test engine. Try again.' }])
  })

  it('keeps only the last 2,000 characters of a long output', () => {
    const s = watched()
    s.stdout('Failed: early on\n' + 'x'.repeat(1990))
    s.exit(1)
    expect(s.events).toEqual([{ type: 'failed', error: 'Couldn’t sign in to Test engine. Try again.' }])
  })
})
