import { readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { defineCollection } from 'astro:content'
import { glob, type Loader, type LoaderContext } from 'astro/loaders'
import { docsLoader } from '@astrojs/starlight/loaders'
import { docsSchema } from '@astrojs/starlight/schema'
import { CONTRIBUTE, CONTRIBUTING, EXTENSION_DOCS, OVERVIEW, firstHeading, siteIdOf } from './lib/build-docs.mjs'

const EDIT = 'https://github.com/billwang7599/kothar/edit/main/'

/** A view of the store holding only the ids `owns` accepts, so one loader's clean-up can't delete another's pages. */
function scoped(context: LoaderContext, owns: (id: string) => boolean): LoaderContext {
  const store = new Proxy(context.store, {
    get: (target, key) =>
      key === 'keys' ? () => target.keys().filter(owns) : Reflect.get(target, key, target),
  })
  return { ...context, store }
}

/**
 * Repo Markdown published in place: its id comes from its path, its title from its first heading when it has no front
 * matter, and its edit link points at the file in the repo.
 */
function repoPages(base: string, pattern: string[]): Loader {
  const files = glob({
    base,
    pattern,
    generateId: ({ entry }) => siteIdOf(join(base, entry))!,
  })
  return {
    name: 'kothar-repo-pages',
    load: (context) =>
      files.load({
        ...context,
        async parseData(entry) {
          const path = entry.filePath!
          const repoPath = relative(dirname(CONTRIBUTING), path)
          const data = { ...entry.data, editUrl: entry.data.editUrl ?? `${EDIT}${repoPath}` }
          data.title ??= firstHeading(await readFile(path, 'utf8'))
          return context.parseData({ ...entry, data })
        },
      }),
  }
}

const isRepoPage = (id: string) => id.startsWith('docs/build/') || id === OVERVIEW || id === CONTRIBUTE
const loaders = [
  { loader: docsLoader(), owns: (id: string) => !isRepoPage(id) },
  { loader: repoPages(EXTENSION_DOCS, ['**/*.md', '!SUMMARY.md']), owns: (id: string) => id.startsWith('docs/build/') || id === OVERVIEW },
  { loader: repoPages(dirname(CONTRIBUTING), ['CONTRIBUTING.md']), owns: (id: string) => id === CONTRIBUTE },
]

export const collections = {
  docs: defineCollection({
    loader: {
      name: 'kothar-docs',
      async load(context) {
        for (const { loader, owns } of loaders) await loader.load(scoped(context, owns))
      },
    },
    schema: docsSchema(),
  }),
}
