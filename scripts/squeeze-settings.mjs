// Settings for the squeeze check (check-squeeze.mjs): what the core tells the window, rewritten with names as long as
// real ones get (paths with spaces, MCP tools with no space to wrap at), and what to look for on each page. The core
// itself runs as usual; only its messages to this page change, so nothing here depends on an engine or a server.

const SPACE = 'Design philosophy research for the desktop app, its website and the extension catalog'
const TOOL = 'mcp__payments_platform_staging__list_customer_subscription_invoices_with_line_items_and_tax_breakdown'
const SERVER = 'payments-platform-staging-us-east-1-internal-gateway'
const ABOUT =
  'Lists every invoice for a subscription with its line items, taxes and discounts, newest first, and says which of them are still open or overdue.'
const HOME = '/Users/someone/Library/Application Support/Kothar'
const FOLDER = '/Users/someone/Documents/projects/a-monorepo-with-quite-a-long-name'
const ENGINE = 'Antigravity CLI through a company gateway'

/** The community extension the check opens a page of: a long name, and tools with and without a description. */
export const EXTENSION = { id: 'squeeze-ext', name: 'Invoices and subscriptions for the payments platform' }

const tools = [
  { name: 'read_page', description: 'Reads a page.', tokens: 40 },
  { name: 'search_everything', description: ABOUT, tokens: 1840 },
  { name: TOOL, description: ABOUT, tokens: 12_840 },
  { name: `${TOOL}_without_a_description`, tokens: 12_840 },
]
const parts = [
  { name: 'Git folders edited in place', tokens: 120, source: 'core' },
  { name: 'Showing files', tokens: 80, source: 'core' },
  { name: `${EXTENSION.name}: instructions`, tokens: 900, source: 'extension' },
  { name: 'Learned', tokens: 2400, source: 'extension', block: { title: 'Learned', counted: 'own', from: EXTENSION.name } },
  // The reported case: a long path with a space in it, and no description to give way.
  { name: `Instructions file: ${HOME}/AGENTS.md`, tokens: 700, source: 'context' },
  { name: `Instructions file: ${HOME}/chats/3f9a1c02/attachments/reference/CLAUDE.md`, tokens: 700, source: 'context' },
  ...['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].map((file) => ({ name: `Instructions file: ${FOLDER}/${file}`, tokens: 1500, source: 'context' })),
  { name: `File: ${FOLDER}/docs/architecture/decisions/a-rather-long-file-name-about-one-decision.md`, tokens: 3000, source: 'context' },
]
const sum = (items) => items.reduce((total, item) => total + item.tokens, 0)
const section = (id, source, label, items, more) => ({ id, source, label, items, tokens: sum(items), ...more })

// A space's total, and how it reads.
const COUNTED = 98_400
export const COUNTED_TEXT = '98k'
const cost = (chat) => ({
  chat,
  tokens: COUNTED,
  sections: [
    section('context', 'context', 'Instructions', parts),
    section('kothar', 'kothar', 'Kothar', tools.slice(0, 2)),
    section('extension:mcp', 'extension', 'MCP servers', tools.map((tool) => ({ ...tool, group: SERVER })), { extension: 'mcp', pending: [`${SERVER}-reporting`, 'github'] }),
    section(`extension:${EXTENSION.id}`, 'extension', EXTENSION.name, tools, { extension: EXTENSION.id }),
  ],
  declared: { [EXTENSION.id]: tools },
})

const engineTools = {
  enabled: true,
  engines: [
    {
      engine: 'fake',
      name: ENGINE,
      enabled: true,
      tools: [
        { name: 'Bash', capability: 'shell', group: 'core', defaultOn: true, on: true },
        { name: 'Edit', capability: 'edit', group: 'core', defaultOn: true, on: false, saved: true },
        { name: TOOL, capability: 'background-shell', group: 'replaced', defaultOn: false, on: false, replacedBy: EXTENSION.name },
        { name: `${TOOL}_New`, group: 'outside', isNew: true, defaultOn: true, on: false, saved: true },
      ],
    },
  ],
}

const extension = {
  ...EXTENSION,
  description: `${ABOUT} It works with every provider the platform knows.`,
  enabled: true,
  settings: [
    { key: 'mode', label: 'Which invoices agents may read and summarise', description: ABOUT, type: 'select', default: 'a', options: [{ value: 'a', label: 'Only the ones from this year that are open' }] },
    { key: 'note', label: 'Note', type: 'text', default: '', rows: 1 },
  ],
  values: { mode: 'a', note: '' },
  community: { version: '1.0.0', author: 'someone-with-a-long-account-name', uses: [], source: 'marketplace', repo: 'someone-with-a-long-account-name/invoices-and-subscriptions-extension', running: '1.0.0' },
}

const email = 'finance-automation+staging-us-east-1@payments-platform.example.com'
const accounts = {
  engine: 'fake',
  active: 'default',
  apiKeys: true,
  accounts: [
    { id: 'default', kind: 'login', signedIn: true, label: email, plan: 'Max', limits: { at: '2026-12-01T00:00:00.000Z', windows: [{ kind: 'short', usedFraction: 0.42, resetsAt: '2030-12-01T06:00:00.000Z' }, { kind: 'weekly', label: 'Weekly, for the largest model only', usedFraction: 0.92 }] } },
    { id: 'second', kind: 'login', signedIn: false, label: `second-${email}` },
  ],
}

/** One message from the core, as this page should get it. tokens: whether token counts show. */
export function longSettings(message, tokens) {
  const workFolder = (folder) => ({ ...folder, showTokens: tokens || undefined, path: `${HOME}/work`, defaultPath: `${HOME}/work` })
  if (message.type === 'workFolder.updated') return { ...message, workFolder: workFolder(message.workFolder) }
  if (message.type === 'toolCost') {
    const chat = message.cost.chat ?? { id: message.for, engine: 'fake' }
    return { ...message, cost: cost({ ...chat, name: SPACE, engineName: ENGINE }) }
  }
  if (message.type !== 'snapshot') return message
  return {
    ...message,
    engineTools,
    communityExtensions: true,
    workFolder: workFolder(message.workFolder),
    extensions: [...message.extensions, extension],
    accounts: [accounts],
    engines: message.engines.map((engine) => ({ ...engine, name: ENGINE, limits: true })),
    chats: message.chats.map((chat) => (chat.parentId ? chat : { ...chat, folders: [FOLDER] })),
    instructions: { path: `${HOME}/AGENTS.md`, text: 'Answer in short sentences.' },
  }
}

/**
 * Runs in the page: text that runs out of the box around it (up to the first box that cuts or scrolls), text cut with
 * no way to read the rest, and a page that scrolls sideways. Reads the whole page, not only what's in the window.
 */
export function findOutside() {
  const problems = []
  const page = [...document.querySelectorAll('[data-popup="settings"] [role="tabpanel"]')].find((el) => el.checkVisibility())
  if (!page) return ['no Settings page is open']
  const words = (node) => `"${(node.textContent ?? '').trim().slice(0, 60)}"`
  // A quiet button is pulled out by its own padding (8, DESIGN.md), so its words end at the card's edge: that much may pass.
  if (page.scrollWidth > page.clientWidth + 8) problems.push(`the page scrolls sideways: ${page.scrollWidth}px of content in ${page.clientWidth}px`)
  const edge = page.getBoundingClientRect().left + page.clientLeft + page.clientWidth
  if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('the window scrolls sideways')
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const own = node.parentElement
    if (!node.textContent?.trim() || !own.checkVisibility({ visibilityProperty: true }) || own.closest('.sr-only, textarea, [data-squeeze-ok]')) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const text = range.getBoundingClientRect()
    if (!text.width) continue
    for (let box = own; box && page.contains(box); box = box.parentElement) {
      const style = getComputedStyle(box)
      if (style.overflowX !== 'visible') {
        const cut = box.scrollWidth > box.clientWidth + 1
        const reads = style.overflowX === 'auto' || style.overflowX === 'scroll' || box.closest('[data-hint-cut], button[role="combobox"]')
        if (box === page ? text.right > edge + 1 : cut && !reads) problems.push(`cut with no way to read the rest: ${words(node)}`)
        break
      }
      if (style.display === 'inline' || style.display === 'contents') continue
      const { left, right } = box.getBoundingClientRect()
      if (text.right > right + 1 || text.left < left - 1) {
        problems.push(`runs ${Math.round(Math.max(text.right - right, left - text.left))}px out of its box: ${words(node)}`)
        break
      }
    }
  }
  return [...new Set(problems)]
}
