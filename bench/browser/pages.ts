// The fixed local pages every tool is run against. Plain HTML from code (seeded, so every run serves the same bytes),
// served on 127.0.0.1 with small fixed delays where a real site would fetch. No network leaves the machine.
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'

const doc = (title: string, body: string, script = '', head = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width"><style>body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:960px;padding:16px}nav a{display:block}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:2px 6px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.card{border:1px solid #ddd;padding:8px}#banner{position:fixed;inset:auto 0 0 0;background:#222;color:#fff;padding:24px;z-index:10}</style>${head}</head><body>${body}<script>${script}</script></body></html>`

// A small seeded generator, so filler text is the same every run.
function words(seed: number) {
  const pool = 'the a browser agent reads page text quickly while tools wait for network quiet before clicking buttons forms tabs and links in order to finish a task without stealing focus from the person working nearby every action costs time tokens money'.split(' ')
  let s = seed
  const next = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff), s)
  return (n: number) => Array.from({ length: n }, () => pool[next() % pool.length]).join(' ')
}

const article = () => {
  const w = words(1)
  const paras = Array.from({ length: 14 }, (_, i) => `<p>${w(70)}${i === 6 ? ' The quarterly figure was <strong>4,812 units</strong>.' : ''}</p>`).join('')
  return doc(
    'Article: Agents and the open web',
    `<header><a href="/">Home</a> · <a href="/docs">Docs</a> · <a href="/form">Sign up</a></header><main><article><h1>Agents and the open web</h1><p><em>By A. Writer · 12 min read</em></p>${paras}<h2>Further reading</h2><ul>${Array.from({ length: 6 }, (_, i) => `<li><a href="/docs#s${i}">Section ${i}</a></li>`).join('')}</ul></article></main><footer><p>© Bench</p></footer>`,
  )
}

const docs = () => {
  const w = words(2)
  const nav = Array.from({ length: 120 }, (_, i) => `<a href="#s${i}">Section ${i}: ${w(3)}</a>`).join('')
  const sections = Array.from(
    { length: 60 },
    (_, i) =>
      `<section id="s${i}"><h2>Section ${i}</h2><p>${w(90)}</p>${i === 41 ? '<p>The default rate limit is 600 requests per minute per key.</p>' : ''}<pre><code>const client${i} = connect({ retries: ${i % 5}, timeoutMs: ${1000 + i} })</code></pre><table><tr><th>Option</th><th>Type</th><th>Default</th></tr>${Array.from({ length: 4 }, (_, j) => `<tr><td>opt${i}_${j}</td><td>number</td><td>${j * 10}</td></tr>`).join('')}</table></section>`,
  ).join('')
  return doc('Docs: Reference', `<nav aria-label="Docs">${nav}</nav><main><h1>Reference</h1>${sections}</main>`)
}

const form = () =>
  doc(
    'Sign up',
    `<main><h1>Create your account</h1><form id="f"><label>Full name <input name="name" autocomplete="off"></label><br><label>Email <input name="email" type="email"></label><br><label>Password <input name="pw" type="password"></label><br><label>Country <select name="country"><option>Canada</option><option>France</option><option>Japan</option><option>United States</option></select></label><br><label><input type="checkbox" name="terms"> I agree to the terms</label><br><fieldset><legend>Plan</legend><label><input type="radio" name="plan" value="free" checked> Free</label><label><input type="radio" name="plan" value="pro"> Pro</label></fieldset><label>About you <textarea name="about"></textarea></label><br><button type="submit">Create account</button></form><p id="out" role="status"></p></main>`,
    "f.onsubmit = async (e) => { e.preventDefault(); await fetch('/api/signup', { method: 'POST' }); out.textContent = 'Thanks, ' + (f.name.value || 'friend') + '! Check your email.' }",
  )

// A single-page app: an empty shell, its data fetched (120 ms), 600 cards rendered by script, category buttons that
// re-render and a filter box that filters as you type.
const spa = () =>
  doc(
    'Shop app',
    `<div id="app"><p>Loading…</p></div>`,
    `
const cats = ['All', 'Shoes', 'Shirts', 'Hats', 'Bags', 'Socks']
let items = [], cat = 'All', q = ''
const render = () => {
  const shown = items.filter((i) => (cat === 'All' || i.cat === cat) && i.name.toLowerCase().includes(q.toLowerCase()))
  app.innerHTML = '<header><h1>Shop</h1><nav aria-label="Categories">' + cats.map((c) => '<button data-cat="' + c + '" aria-pressed="' + (c === cat) + '">' + c + '</button>').join('') + '</nav><label>Filter <input id="q" value="' + q + '"></label><p role="status">' + shown.length + ' items</p></header><main class="grid">' + shown.map((i) => '<div class="card"><h3>' + i.name + '</h3><p>' + i.cat + ' · $' + i.price + '</p><button>Add ' + i.name + ' to cart</button> <a href="/item/' + i.id + '">Details</a></div>').join('') + '</main>'
  document.getElementById('q').oninput = (e) => { q = e.target.value; const pos = e.target.selectionStart; render(); const box = document.getElementById('q'); box.focus(); box.setSelectionRange(pos, pos) }
  for (const b of document.querySelectorAll('[data-cat]')) b.onclick = () => { cat = b.dataset.cat; render() }
}
fetch('/api/products').then((r) => r.json()).then((list) => { items = list; render() })`,
  )

const PRODUCTS = (() => {
  const cats = ['Shoes', 'Shirts', 'Hats', 'Bags', 'Socks']
  const adj = ['Red', 'Blue', 'Trail', 'Classic', 'Light', 'Wool', 'Canvas', 'Linen', 'Retro', 'Swift']
  return JSON.stringify(Array.from({ length: 600 }, (_, i) => ({ id: i, cat: cats[i % 5], name: `${adj[i % 10]} ${cats[i % 5].slice(0, -1)} ${i}`, price: 10 + ((i * 37) % 90) })))
})()

const cookie = () => {
  const w = words(3)
  return doc(
    'News: Local story',
    `<main><h1>Local story</h1>${Array.from({ length: 8 }, () => `<p>${w(60)}</p>`).join('')}</main><div id="banner" role="dialog" aria-label="Cookies"><p>We use cookies to improve your experience.</p><button id="accept">Accept all</button> <button>Manage choices</button></div>`,
    "accept.onclick = () => { document.cookie = 'ok=1'; banner.remove() }",
  )
}

export const PAGES: Record<string, string> = { '/article': article(), '/docs': docs(), '/form': form(), '/spa': spa(), '/cookie': cookie() }

/** What each page is, for the report. */
export const PAGE_NOTES: Record<string, string> = {
  '/article': 'a ~1,000-word article with links',
  '/docs': 'a long docs page: 120-link sidebar, 60 sections with code and tables',
  '/form': 'a sign-up form (text, email, password, select, checkbox, radios, textarea); submit fetches (40 ms)',
  '/spa': 'an app shell that fetches (120 ms) and renders 600 cards (~1,800 elements), category buttons, filter-as-you-type',
  '/cookie': 'a short news story under a fixed cookie banner (role=dialog)',
}

// Saved copies of heavy real pages (fetch-real.ts), served at /real/<name> when they've been fetched.
const REAL_DIR = join(import.meta.dirname, 'real')
// type: a text field on the page (role "name" as the tools print it) that the bench types into.
export const REAL_PAGES: Record<string, { note: string; find: string; marker: string; type?: string }> = {
  '/real/hn': { note: 'Hacker News comment thread, 544 comments', find: 'goal drift', marker: 'goal drift', type: 'textbox' },
  '/real/github-pr': { note: 'GitHub pull request with 208 comments, conversation tab (logged out)', find: 'mapped type', marker: 'Template literal types' },
  '/real/python-docs': { note: 'Python docs, Built-in Types (one long reference page)', find: 'str.split', marker: 'Built-in Types', type: 'searchbox "Quick search"' },
  '/real/ikea-grid': { note: 'IKEA US chairs category, product grid', find: 'chair', marker: 'hairs', type: 'combobox "Search by product"' },
}
export const realAvailable = () => Object.keys(REAL_PAGES).filter((path) => existsSync(join(REAL_DIR, `${path.slice('/real/'.length)}.html`)))
const realCache = new Map<string, string>()

export async function servePages() {
  const server = createServer((request, response: ServerResponse) => {
    const path = (request.url ?? '/').split('?')[0]!.split('#')[0]!
    if (path === '/api/products') return void setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' }).end(PRODUCTS), 120)
    if (path === '/api/signup') return void setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' }).end('{}'), 40)
    if (path === '/favicon.ico') return void response.writeHead(204).end()
    if (path.startsWith('/real/') && REAL_PAGES[path]) {
      let html = realCache.get(path)
      if (html === undefined) realCache.set(path, (html = readFileSync(join(REAL_DIR, `${path.slice('/real/'.length)}.html`), 'utf8')))
      return void response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
    }
    const html = PAGES[path] ?? (path.startsWith('/item/') || path === '/' ? doc('Item', `<h1>${path}</h1>`) : undefined)
    if (!html) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  return {
    base,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
