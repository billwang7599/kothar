import { describe, expect, it } from 'vitest'
import { parseToml } from './toml.ts'

describe('parseToml', () => {
  it('reads TOML strings with escapes, numbers, booleans and dotted keys', () => {
    expect(parseToml('a.b = "x\\ty"\nn = 1_000\nt = true\n[s]\nk = \'#not comment\' # comment')).toEqual({ a: { b: 'x\ty' }, n: 1000, t: true, s: { k: '#not comment' } })
  })

  it('reads quoted table names, arrays across lines and inline tables', () => {
    const text = '[servers."my server"]\nargs = [\n  "-y", # yes\n  "pkg",\n]\nenv = { A = "1", "B C" = \'2\' }'
    expect(parseToml(text)).toEqual({ servers: { 'my server': { args: ['-y', 'pkg'], env: { A: '1', 'B C': '2' } } } })
  })

  it("skips a line it can't read and an array of tables, and reads the rest", () => {
    expect(parseToml('a = 1\nwhat is this\nb = ?\n[[list]]\nc = 3\n[t]\ne = 5')).toMatchObject({ a: 1, t: { e: 5 } })
    expect(parseToml('b = ?\n[[list]]\nc = 3')).toEqual({})
  })
})
