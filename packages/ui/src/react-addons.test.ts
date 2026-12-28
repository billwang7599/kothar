// @vitest-environment jsdom
import { transform } from 'sucrase'
import { afterEach, expect, test, vi } from 'vitest'
import { addonsIn, FRAME_ADDONS } from './frame/addons.ts'
import { FRAME_ERROR_KEY, postFrameError } from './frame/report.ts'
import { frameCsp, frameErrorOf } from './html-frame.tsx'

const compiled = (source: string) => transform(source, { transforms: ['jsx', 'typescript', 'imports'], jsxRuntime: 'automatic', production: true }).code

afterEach(() => vi.restoreAllMocks())

test('a component that imports recharts and lucide-react asks for both add-ons, once each', () => {
  const code = compiled(`import { useState } from 'react'
import { LineChart, Line } from 'recharts'
import { Bar } from "recharts"
import { TrendingUp } from 'lucide-react'
import { motion } from 'framer-motion'
export default () => <LineChart><Line /><TrendingUp /></LineChart>`)
  expect(addonsIn(code)).toEqual(['recharts', 'lucide-react'])
})

test('an add-on already loaded is not loaded again', () => {
  const code = compiled(`import { PieChart } from 'recharts'\nexport default () => <PieChart />`)
  expect(addonsIn(code, (name) => name === 'recharts')).toEqual([])
})

test('a component with only React needs no add-on', () => {
  expect(addonsIn(compiled(`import { useState } from 'react'\nexport default () => <p>{useState(1)[0]}</p>`))).toEqual([])
})

test('the frame allows the add-ons with React, and only with React', () => {
  const withReact = frameCsp(false, ['react'])
  for (const file of Object.values(FRAME_ADDONS)) expect(withReact).toContain(`/frame/${file}.js`)
  expect(frameCsp(false, ['mermaid'])).not.toContain('/frame/recharts.js')
  expect(frameCsp(false)).not.toContain('/frame/lucide.js')
  expect(withReact).toContain("connect-src 'none'")
})

test('an error from Kothar’s own frame scripts reaches the window with its message, not as "Script error."', () => {
  const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  postFrameError(new Error('"framer-motion" can\'t be imported here'))
  const [message] = post.mock.calls[0]!
  expect((message as Record<string, string>)[FRAME_ERROR_KEY]).toContain('"framer-motion" can\'t be imported here')
  expect(frameErrorOf(message)).toContain('framer-motion')
  postFrameError('plain text')
  expect(frameErrorOf(post.mock.calls[1]![0])).toBe('plain text')
})

test('a diagram with a mistake says what the mistake is, and nothing thrown ever reads "[object Object]"', () => {
  const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
  const said = (error: unknown) => {
    postFrameError(error)
    return frameErrorOf(post.mock.calls.at(-1)![0])
  }
  // What Mermaid 12 rejects with: a plain object around the real error.
  const parse = 'Parse error on line 2:\nflowchart TD  A --\n------------------^\nExpecting \'NODE_STRING\', got \'EOF\''
  expect(said({ str: parse, message: parse, hash: { line: 1 }, error: new Error(parse) })).toBe(parse)
  expect(said({ code: 404 })).toBe('{"code":404}')
  const loop: Record<string, unknown> = {}
  loop.self = loop
  for (const nothing of [{}, loop, undefined, null, '', { message: '' }]) expect(said(nothing)).not.toMatch(/\[object|undefined|null|^\{\}$/)
  expect(said(0)).toBe('0')
})
