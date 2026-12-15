// npm run chart [-- --in results/replay --out results/replay/chart.png]
// Tokens sent per turn (input plus cache reads and writes, every model call of the turn), one panel per conversation,
// from the replay's turns.jsonl. Draws an SVG and has headless Chrome (CHROME, or Google Chrome's usual place) turn it
// into a PNG; the SVG stays beside it.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import type { TurnRow } from './replay.ts'

const COLORS: Record<string, string> = { 'claude-code@167k': '#c2410c', 'claude-code@40k': '#f59e0b', kothar: '#2563eb' }
const LABELS: Record<string, string> = {
  'claude-code@167k': 'Plain Claude Code (compacts at 167k)',
  'claude-code@40k': 'Plain Claude Code (compacts at 40k)',
  kothar: 'Kothar (fresh session + memory view)',
}
const W = 1200
const PANEL_H = 330
const M = { left: 80, right: 30, top: 50, bottom: 40 }

const niceMax = (value: number) => {
  const step = 10 ** Math.floor(Math.log10(value))
  return Math.ceil(value / step) * step
}
const short = (n: number) => (n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}k` : String(n))

function panel(rows: TurnRow[], title: string, top: number) {
  const arms = [...new Set(rows.map((r) => r.arm))]
  const turns = Math.max(...rows.map((r) => r.turn)) + 1
  const yMax = niceMax(Math.max(...rows.map((r) => r.sentTokens)))
  const plotW = W - M.left - M.right
  const plotH = PANEL_H - M.top - M.bottom
  const x = (turn: number) => M.left + (turn / Math.max(1, turns - 1)) * plotW
  const y = (value: number) => top + M.top + plotH - (value / yMax) * plotH
  const parts = [`<text x="${M.left}" y="${top + 28}" font-size="17" font-weight="600">${title}</text>`]
  for (let i = 0; i <= 4; i++) {
    const value = (yMax / 4) * i
    parts.push(`<line x1="${M.left}" x2="${W - M.right}" y1="${y(value)}" y2="${y(value)}" stroke="#e5e7eb"/>`)
    parts.push(`<text x="${M.left - 8}" y="${y(value) + 4}" font-size="12" text-anchor="end" fill="#6b7280">${short(value)}</text>`)
  }
  for (const turn of [0, Math.round((turns - 1) / 2), turns - 1]) {
    parts.push(`<text x="${x(turn)}" y="${top + PANEL_H - 18}" font-size="12" text-anchor="middle" fill="#6b7280">turn ${turn + 1}</text>`)
  }
  for (const arm of arms) {
    const points = rows.filter((r) => r.arm === arm).map((r) => `${x(r.turn).toFixed(1)},${y(r.sentTokens).toFixed(1)}`)
    const dash = arm === 'claude-code@40k' ? ' stroke-dasharray="5 3"' : ''
    parts.push(`<polyline points="${points.join(' ')}" fill="none" stroke="${COLORS[arm] ?? '#000'}" stroke-width="1.6"${dash}/>`)
  }
  return parts.join('\n')
}

export function chartSvg(rows: TurnRow[]) {
  const fixtures = [...new Set(rows.map((r) => r.fixture))]
  const arms = [...new Set(rows.map((r) => r.arm))]
  const legendTop = 20 + fixtures.length * PANEL_H
  const height = legendTop + 30 + arms.length * 22
  const body = fixtures.map((f, i) => {
    const turns = Math.max(...rows.filter((r) => r.fixture === f).map((r) => r.turn)) + 1
    return panel(rows.filter((r) => r.fixture === f), `${f === 'short' ? 'Short' : 'Long'} conversation (${turns} turns): tokens sent per turn (input + cache)`, 10 + i * PANEL_H)
  })
  const legend = arms.map((arm, i) => {
    const ly = legendTop + 20 + i * 22
    return `<line x1="${M.left}" x2="${M.left + 30}" y1="${ly - 4}" y2="${ly - 4}" stroke="${COLORS[arm]}" stroke-width="3"/><text x="${M.left + 40}" y="${ly}" font-size="13">${LABELS[arm] ?? arm}</text>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" font-family="-apple-system, Helvetica, Arial, sans-serif">
<rect width="100%" height="100%" fill="#fff"/>
${body.join('\n')}
${legend.join('\n')}
</svg>
`
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { in: { type: 'string', default: 'results/replay' }, out: { type: 'string' } } })
  const rows: TurnRow[] = readFileSync(join(values.in, 'turns.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const png = resolve(values.out ?? join(values.in, 'chart.png'))
  const svgPath = png.replace(/\.png$/, '.svg')
  const svg = chartSvg(rows)
  writeFileSync(svgPath, svg)
  const height = Number(svg.match(/height="(\d+)"/)![1])
  const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  execFileSync(chrome, ['--headless', '--disable-gpu', '--hide-scrollbars', `--screenshot=${png}`, `--window-size=${W},${height}`, pathToFileURL(svgPath).href], { stdio: 'ignore' })
  console.log(png)
}
