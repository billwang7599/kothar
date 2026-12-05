import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

// An extension's hint shows on hover, after a pause (packages/ui/DESIGN.md, When to use a tooltip): a few words, never
// a paragraph. Two kinds of hint aren't hovers and may say a little more: a form field's, drawn as a line under the
// field, and a setting's, drawn under ⓘ on its Settings row.
const MAX_WORDS = 10

const dir = import.meta.dirname
const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.ts$/.test(f) && !/\.test\./.test(f) && !f.includes('node_modules'))

// The object literal a hint sits in, brace to brace.
function enclosing(src: string, at: number) {
  const match = (from: number, step: 1 | -1, open: string, close: string) => {
    let depth = 0
    for (let i = from; i >= 0 && i < src.length; i += step) {
      if (src[i] === close) depth++
      else if (src[i] === open) {
        if (depth === 0) return i
        depth--
      }
    }
    return from
  }
  return src.slice(match(at, -1, '{', '}'), match(at, 1, '}', '{') + 1)
}

const notHover = (object: string) =>
  // A form field: a name and a label, with a placeholder, rows or value.
  (/\bname:/.test(object) && /\blabel:/.test(object) && /\b(placeholder|rows|value):/.test(object)) ||
  // A setting: its key, label and type, with a description.
  (/\bkey:/.test(object) && /\blabel:/.test(object) && /\bdescription:/.test(object) && /\btype:/.test(object))

it('keeps every hover hint in an extension to a few words', () => {
  const long: string[] = []
  for (const file of files) {
    const src = readFileSync(join(dir, file), 'utf8')
    for (const m of src.matchAll(/\bhint:\s*(?:[^,\n]*\?\s*)?(['`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
      const words = m[2]!.replace(/\$\{[^}]*\}/g, 'X').split(/\s+/).filter(Boolean).length
      if (words > MAX_WORDS && !notHover(enclosing(src, m.index!))) long.push(`${file}: ${m[2]}`)
    }
  }
  expect(long).toEqual([])
})
