// Controls shown only on hover (a row's ⋯, a file's Open) stay clickable while hidden: the browser doesn't always have
// :hover when a click lands (the first click into the window, after a menu closes under a still pointer, a tap), and a
// click-through control let that click fall to whatever was under it (DESIGN.md, Revealed on hover).
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : [],
  )

test('no control turns click-through until hovered', () => {
  const found = files(import.meta.dirname).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .map((line, i) => ({ line, at: `${relative(import.meta.dirname, file)}:${i + 1}` }))
      // A hover or focus variant handing clicks back: the control took none until then.
      .filter(({ line }) => /(hover|focus|state=open)[^\s'"`]*:pointer-events-auto/.test(line))
      .map(({ at }) => at),
  )
  expect(found).toEqual([])
})
