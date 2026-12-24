// @ts-check
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const GITHUB = 'https://github.com/billwang7599/kothar'
/** The extension docs, published in place as the wiki's Build section. */
export const EXTENSION_DOCS = join(REPO, 'extension-documentation')
export const CONTRIBUTING = join(REPO, 'CONTRIBUTING.md')
/** Where the extension docs' index.md is published: the Build section's overview. */
export const OVERVIEW = 'docs/writing-an-extension'
export const CONTRIBUTE = 'docs/contribute'

/**
 * Each extension docs page's description on the wiki, by its path in extension-documentation/.
 * @type {Record<string, string>}
 */
export const DESCRIPTIONS = {
  'index.md': 'How to use, build and publish extensions and themes for Kothar.',
  'introduction.md': "What a Kothar extension is, what it can and can't do, and the words these pages use.",
  'using-extensions.md':
    'Turn core features and extensions on and off, install community extensions from the Marketplace, update them, and know the risks.',
  'quick-start.md': 'Build your first Kothar extension from the Hello example, install it from a folder and try it.',
  'anatomy.md':
    'The parts of a community extension - manifest.json, main.mjs and the extension object - and how Kothar loads them.',
  'examples.md':
    'Four extensions to copy, from a one-hook extension to a relay - Home, Processes, Account switching and Browser.',
  'working-together.md':
    "How the agent combines your extension's tools with Kothar's and other extensions', and how to write tools it can combine.",
  'publishing.md': 'Publish an extension from your own GitHub repo, list it in the Marketplace, and ship updates.',
  'themes.md': 'The Kothar theme format, and how to make and publish a theme.',
  'servers.md': 'Share an MCP server as one server.json with no code: its format, the Share button, and how to list it in the Marketplace.',
  'faq.md': "Answers to common questions, and what to do when an extension won't load or behave.",
  'reference/extension.md': 'Every field of the Extension type, with links to the page that covers it.',
  'reference/manifest.md': 'The fields of manifest.json, and what each extension field and host call needs listed in uses.',
  'reference/agents.md':
    "Give agents tools to call, MCP servers to start, text for their instructions, and a view of the chat's history.",
  'reference/events.md': 'React to chats and turns, answer permission requests, and rewrite messages and replies.',
  'reference/panels.md': "Add tabs to the sidebars, popups and docks over the chat, and actions and a status line to a chat's General tab.",
  'reference/settings.md': 'Give an extension settings the user can change, and a setup step that installs what it needs.',
  'reference/host.md':
    'Every call an extension can make through host - chats, messages, accounts, programs, storage and more.',
  'reference/dependencies.md':
    "optionalDependencies, requires, a setting's requires, host.extensionEnabled, onDependencyChanged, and sharing an API with provides, host.provide and host.use.",
  'reference/types.md': 'The data types extensions receive - chats, spaces, log entries and engine events.',
}

/**
 * What's out of step between the extension docs' pages and DESCRIPTIONS: pages with no description, and descriptions
 * of pages that don't exist. Empty when they match.
 * @param {string} [docs] the folder to check, extension-documentation/ unless a test passes its own
 * @param {Record<string, string>} [descriptions]
 */
export function descriptionDrift(docs = EXTENSION_DOCS, descriptions = DESCRIPTIONS) {
  const pages = readdirSync(docs, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => path.endsWith('.md') && path !== 'SUMMARY.md')
  return [
    ...pages.filter((page) => !descriptions[page]).map((page) => `${page} has no entry in DESCRIPTIONS`),
    ...Object.keys(descriptions)
      .filter((page) => !pages.includes(page))
      .map((page) => `DESCRIPTIONS names ${page}, which doesn't exist`),
  ]
}

/**
 * Search words that rank The host first for its calls: Pagefind matches a search for `host.wait` as `hostwait`, which
 * the page itself writes once at most. The calls are the names in its table of calls and each call opening a paragraph.
 */
export function hostSearchWords() {
  const host = readFileSync(join(EXTENSION_DOCS, 'reference/host.md'), 'utf8')
  const table = host.slice(host.indexOf('| Calls |')).split('\n\n')[0]
  const names = [
    ...table.split('\n').flatMap((row) => [...(row.split('|')[1] ?? '').matchAll(/`(\w+)`/g)].map((m) => m[1])),
    ...[...host.matchAll(/^`(\w+)\(/gm)].map((m) => m[1]),
  ]
  return [...new Set(names)].map((name) => `host${name}`.toLowerCase()).join(' ')
}

/** The wiki id of a repo Markdown file the site publishes, or undefined for one it doesn't. */
export function siteIdOf(/** @type {string} */ file) {
  if (file === CONTRIBUTING) return CONTRIBUTE
  const inDocs = relative(EXTENSION_DOCS, file)
  if (inDocs.startsWith('..') || !inDocs.endsWith('.md')) return undefined
  const page = inDocs.split(sep).join('/').replace(/\.md$/, '')
  if (page === 'SUMMARY') return undefined
  return page === 'index' ? OVERVIEW : `docs/build/${page}`
}

/** The text of a Markdown file's first `# ` heading, without inline code ticks. */
export function firstHeading(/** @type {string} */ markdown) {
  const line = markdown.split('\n').find((l) => /^# \S/.test(l))
  return line?.slice(2).replaceAll('`', '').trim()
}

/** The Build sidebar, in SUMMARY.md's order: a link line is a page, a bare line opens a group of the lines under it. */
export function buildSidebar() {
  const lines = readFileSync(join(EXTENSION_DOCS, 'SUMMARY.md'), 'utf8').split('\n')
  /** @type {any[]} */
  const items = []
  /** @type {any[] | undefined} */
  let group
  for (const line of lines) {
    const m = line.match(/^(\s*)- (?:\[(.+)\]\((.+)\)|(.+))$/)
    if (!m) continue
    const [, indent, label, href, heading] = m
    if (heading) {
      group = []
      items.push({ label: heading.trim(), items: group })
      continue
    }
    const id = siteIdOf(join(EXTENSION_DOCS, href))
    const item = id === OVERVIEW ? { slug: OVERVIEW, label: 'Overview' } : { slug: id, label }
    ;(indent && group ? group : items).push(item)
    if (!indent) group = undefined
  }
  return [...items, { slug: CONTRIBUTE, label: 'Contribute' }]
}

/** Where a relative link in a published repo page points on the site: a wiki page, or the file on GitHub. */
function siteUrl(/** @type {string} */ from, /** @type {string} */ url) {
  if (/^([a-z][a-z+.-]*:|#|\/)/i.test(url)) return url
  const [path, hash] = url.split('#')
  const target = resolve(dirname(from), decodeURI(path))
  const fragment = hash ? `#${hash}` : ''
  const id = siteIdOf(target)
  if (id) return `/${id}/${fragment}`
  const folder = path.endsWith('/') || (existsSync(target) && statSync(target).isDirectory())
  const repoPath = relative(REPO, target).split(sep).join('/')
  return `${GITHUB}/${folder ? 'tree' : 'blob'}/main/${repoPath}${fragment}`
}

/**
 * A Sätteri plugin that lets the repo's Markdown read the same on GitHub and on the site: it drops a published page's
 * `# ` title, which Starlight draws from the page's title, and points its relative links at wiki pages or GitHub.
 * @param {{ fileURL?: URL }} document
 */
export function repoPagesPlugin({ fileURL }) {
  const path = fileURL && fileURLToPath(fileURL)
  const id = path && siteIdOf(path)
  if (!id) return undefined
  let titled = false
  /** @param {any} node @param {any} ctx */
  const relink = (node, ctx) => ctx.setProperty(node, 'url', siteUrl(path, node.url))
  return {
    name: 'kothar-repo-pages',
    /** The links validator names a page by its path under src/content/docs unless its front matter gives a slug. */
    /** @param {any} _root @param {any} ctx */
    before(_root, ctx) {
      const frontmatter = ctx.data.astro?.frontmatter
      if (frontmatter) frontmatter.slug ??= id
    },
    /** @param {any} node @param {any} ctx */
    heading(node, ctx) {
      if (node.depth !== 1 || titled) return
      titled = true
      ctx.removeNode(node)
    },
    link: relink,
    definition: relink,
  }
}

/** A Sätteri HTML plugin that opens wiki links to GitHub in a new tab, like the site's own GitHub links. */
export const newTabPlugin = {
  name: 'kothar-new-tab',
  element: {
    filter: ['a'],
    /** Returns the link with target and rel added when it points at GitHub; leaves other links alone. */
    /** @param {any} node */
    visit(node) {
      const href = node.properties?.href
      if (typeof href !== 'string' || !href.startsWith('https://github.com/')) return
      return { ...node, properties: { ...node.properties, target: '_blank', rel: ['noopener'] } }
    },
  },
}
