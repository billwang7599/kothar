import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// What keeps code the window doesn't need at launch out of its launch files (bench/perf → bundle).

const here = new URL('.', import.meta.url)
const sources = (readdirSync(here, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))

test("no window code uses Motion's animate(): it brings ~18 kB of timeline code into the launch code", () => {
  const using = sources.filter((f) => /import \{[^}]*\banimate\b[^}]*\} from 'motion\/react'/.test(readFileSync(new URL(f, here), 'utf8')))
  expect(using).toEqual([])
  // A one-off spring is the browser's own animation, on the same curve (springCss).
  expect(readFileSync(new URL('chat/note-view.tsx', here), 'utf8')).toContain('springCss(SPRING.layout)')
})
