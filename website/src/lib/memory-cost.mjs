// @ts-check
import { readFileSync } from 'node:fs'

// The Memory page's cost graph and table, as HTML. The numbers are the benchmark replay's own
// (src/data/memory-cost.json, written by scripts/memory-cost.mjs). The SVG holds only the lines and stretches to the
// plot; the words are HTML placed over it, so they keep their size on a phone. Styles: .cost in theme.css. See
// DESIGN.md, "The cost graph".
/** @type {{ chats: { messages: number, plain: { usd: number }, kothar: { usd: number }, cheaperFrom: number | null, points?: number[][] }[] }} */
const data = JSON.parse(readFileSync(new URL('../data/memory-cost.json', import.meta.url), 'utf8'))

const usd = (/** @type {number} */ n) => `$${n.toFixed(2)}`
const count = (/** @type {number} */ n) => n.toLocaleString('en-US')

function graph() {
  const chat = data.chats.find((c) => c.points)
  const points = chat?.points
  const from = chat?.cheaperFrom
  const cross = points?.find((p) => p[0] === from)
  if (!chat || !points || !from || !cross) throw new Error('memory-cost.json: no chat with points and a crossover to draw')
  const X = chat.messages
  const Y = 45 // dollars, the top of the plot
  const NOTE = 31.5 // where the crossover's note sits, in dollars
  const dollars = [0, 10, 20, 30, 40]
  const x = (/** @type {number} */ n) => `left:${((n / X) * 100).toFixed(2)}%`
  const y = (/** @type {number} */ n) => `bottom:${((n / Y) * 100).toFixed(2)}%`
  const line = (/** @type {number} */ side) => points.map((p) => `${p[0]},${(Y - p[side]).toFixed(3)}`).join(' ')
  const alt = `Line graph of total cost over a ${count(X)}-message chat. Kothar costs slightly more at first and becomes cheaper from message ${from}. By message ${count(X)} plain Claude Code has cost ${usd(chat.plain.usd)} and Kothar ${usd(chat.kothar.usd)}.`
  return [
    '<figure class="cost not-content"><figcaption>Total cost so far, by message</figcaption>',
    `<div class="plot" role="img" aria-label="${alt}">`,
    ...dollars.map((d) => `<span class="y" style="${y(d)}">$${d}</span>`),
    ...[0, 500, 1000, 1500, 2000].map((m) => `<span class="x${m % 1000 ? ' half' : ''}" style="${x(m)}">${count(m)}</span>`),
    `<svg viewBox="0 0 ${X} ${Y}" preserveAspectRatio="none" aria-hidden="true">`,
    ...dollars.map((d) => `<line class="grid" x1="0" x2="${X}" y1="${Y - d}" y2="${Y - d}"/>`),
    `<line class="mark" x1="${from}" x2="${from}" y1="${Y - NOTE}" y2="${Y - cross[2]}"/>`,
    `<polyline class="plain" points="${line(1)}"/><polyline class="kothar" points="${line(2)}"/></svg>`,
    `<span class="dot" style="${x(from)};${y(cross[2])}"></span>`,
    `<span class="note" style="${x(from)};${y(NOTE)}">Kothar is cheaper<br>from message ${from}</span>`,
    `<span class="end plain" style="${y(chat.plain.usd)}">Plain Claude Code <b>${usd(chat.plain.usd)}</b></span>`,
    `<span class="end kothar" style="${y(chat.kothar.usd)}">Kothar <b>${usd(chat.kothar.usd)}</b></span>`,
    '</div></figure>',
  ].join('')
}

function table() {
  const head = ['Messages', 'Plain Claude Code', 'Kothar', 'Kothar costs', 'Cheaper from message']
  const rows = data.chats.map((c) => {
    const change = Math.round((c.kothar.usd / c.plain.usd - 1) * 100)
    const costs = `<strong>${Math.abs(change)}% ${change > 0 ? 'more' : 'less'}</strong>`
    return [count(c.messages), usd(c.plain.usd), usd(c.kothar.usd), costs, c.cheaperFrom ?? 'Never']
  })
  return `<table class="cost-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((v) => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}

/** @type {Record<string, () => string>} */
const DRAWN = { '<!-- memory cost graph -->': graph, '<!-- memory cost table -->': table }

/** A Sätteri plugin that puts the graph and the table where a page has their comments. */
export const memoryCostPlugin = {
  name: 'kothar-memory-cost',
  /** @param {any} node @param {any} ctx */
  html(node, ctx) {
    const draw = DRAWN[node.value.trim()]
    if (draw) ctx.setProperty(node, 'value', draw())
  },
}
