// @vitest-environment node
import { runInNewContext } from 'node:vm'
import { minify } from 'terser'
import { expect, test } from 'vitest'
import { OPTIONS } from './tighter-code.ts'

const CODE = `
  const SIZE = 6 * 7
  const TABLE = { used: 'kept', unused: 'never read' }
  function step(n) { return n + SIZE }
  function each(list) { return list.map((n) => step(n) * 2) }
  function layOut(page) { page.clientHeight; return page.reads }
  function check(n) { if (n > 1) throw new Error('Too many: ' + n); return TABLE.used }
  globalThis.out = { each, layOut, check }
`

async function run() {
  const { code } = await minify(CODE, OPTIONS)
  const world: Record<string, any> = {}
  runInNewContext(code!, world)
  return { code: code!, out: world.out }
}

test('the code does what it did, without what nothing reads', async () => {
  const { code, out } = await run()
  expect([...out.each([1, 2])]).toEqual([86, 88])
  expect(out.check(1)).toBe('kept')
  expect(() => out.check(2)).toThrow('Too many: 2')
  expect(code).not.toContain('never read')
  expect(code).toContain('42')
})

test('a property read for what it does stays, as React reads clientHeight to lay the page out', async () => {
  const { out } = await run()
  const page = {
    reads: 0,
    get clientHeight() {
      this.reads++
      return 0
    },
  }
  expect(out.layOut(page)).toBe(1)
})

test('a function used once is not made anew each time its caller runs', async () => {
  const { code } = await run()
  // `step`, still a function of its own beside its caller.
  expect(code.slice(0, code.indexOf('globalThis.out'))).toMatch(/function \w+\(\w+\)\{return \w+\+42\}/)
})
