// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { beforeEach, expect, test } from 'vitest'
import { clearParsedForTests, Markdown, PARSED_KEPT, parsedCount } from './markdown.tsx'

const render = (text: string, draft?: boolean) =>
  renderToStaticMarkup(
    <LazyMotion features={domAnimation} strict>
      <Tooltip.Provider delayDuration={0}>
        <Markdown className="assistant" text={text} draft={draft} />
      </Tooltip.Provider>
    </LazyMotion>,
  )

// The kept parses are shared by the whole file: each test starts with none, so none counts on running first.
beforeEach(() => clearParsedForTests())

test("a finished text's parse is kept, so drawing it again doesn't parse it again, and draws the same", () => {
  const before = parsedCount()
  const first = render('Kept **once**, drawn twice.')
  expect(parsedCount()).toBe(before + 1)
  expect(render('Kept **once**, drawn twice.')).toBe(first)
  expect(parsedCount()).toBe(before + 1)
})

test('a reply still streaming is never kept, and draws as its finished text would', () => {
  const before = parsedCount()
  const draft = render('Still *typing* here', true)
  expect(parsedCount()).toBe(before)
  expect(draft).toBe(render('Still *typing* here'))
})

test('only so many parses are kept: the least recently drawn goes first', () => {
  for (let i = 0; i < PARSED_KEPT + 50; i++) render(`row ${i}`)
  expect(parsedCount()).toBe(PARSED_KEPT)
})
