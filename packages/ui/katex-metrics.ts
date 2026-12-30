/**
 * KaTeX's table of letter sizes, packed, in the build only: about 2,000 letters with five numbers each, 58 KB as code
 * and 22 KB this way. It's unpacked once, as math first loads, to exactly the numbers KaTeX wrote
 * (katex-metrics.test.ts compares the two).
 *
 * Each font is its name, then its letters: how far the letter's code is from the last one's (left out when it's the
 * next), then its five numbers in 100,000ths, base 36, each left out when it's as the last letter had it.
 */
import type { Plugin } from 'vite'

export type Metrics = Record<string, Record<string, number[]>>

const UNIT = 1e5
const START = 'var fontMetricsData = '
const END = '\n};'

function digits(value: number) {
  const units = Math.round(value * UNIT)
  if (units / UNIT !== value) throw new Error(`KaTeX's letter sizes are finer than ${1 / UNIT}: ${value}`)
  return units.toString(36)
}

function packFont([font, letters]: [string, Record<string, number[]>]) {
  let code = 0
  let last: number[] = []
  const rows = Object.entries(letters).map(([at, sizes]) => {
    const step = Number(at) - code
    const cells = [step === 1 ? '' : step.toString(36), ...sizes.map((size, i) => (size === last[i] ? '' : digits(size)))]
    code = Number(at)
    last = sizes
    return cells.join(',').replace(/,+$/, '')
  })
  return `${font} ${rows.join(';')}`
}

export const pack = (metrics: Metrics) => Object.entries(metrics).map(packFont).join('|')

/** The other way round. It goes into the window's code as it's written here, so it uses nothing outside itself. */
export function unpack(packed: string) {
  const fonts: Metrics = {}
  for (const font of packed.split('|')) {
    const [name, rows] = font.split(' ') as [string, string]
    const letters: Record<string, number[]> = (fonts[name] = {})
    let code = 0
    let last: number[] = []
    for (const row of rows.split(';')) {
      const [step, ...cells] = row.split(',')
      code += step ? parseInt(step, 36) : 1
      letters[code] = last = [0, 1, 2, 3, 4].map((i) => (cells[i] ? parseInt(cells[i], 36) / 1e5 : last[i]!))
    }
  }
  return fonts
}

/** Where the table is in KaTeX's code, and what's in it. */
export function findMetrics(code: string) {
  const from = code.indexOf(START) + START.length
  const to = code.indexOf(END, from) + END.length - 1
  if (from < START.length || to < from) throw new Error('KaTeX keeps its letter sizes somewhere else now: see katex-metrics.ts')
  return { from, to, metrics: JSON.parse(code.slice(from, to).replace(/,(\s*\})/g, '$1')) as Metrics }
}

export function packKatex(code: string) {
  const { from, to, metrics } = findMetrics(code)
  return `${code.slice(0, from)}(${unpack.toString()})(${JSON.stringify(pack(metrics))})${code.slice(to)}`
}

export function katexMetrics(): Plugin {
  return {
    name: 'kothar-katex-metrics',
    apply: 'build',
    transform: { filter: { id: /[\\/]katex[\\/]dist[\\/]katex\.mjs$/ }, handler: (code) => ({ code: packKatex(code), map: null }) },
  }
}
