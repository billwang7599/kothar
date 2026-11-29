// @ts-check
import { existsSync, readFileSync, statSync } from 'node:fs'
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
