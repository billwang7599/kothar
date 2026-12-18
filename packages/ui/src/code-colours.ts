import type { HighlightModule } from './highlight.ts'
import { late } from './late.ts'

/**
 * Syntax colours, loaded late (late.ts): the parsers in highlight.ts (about a sixth of what the window read at launch)
 * are fetched once the window is idle after launch, or at once when a code view first needs them, whichever comes
 * first. Until they're in, a code view draws its text plain, in the same font and size, so only its colours change
 * when they arrive. The language names live here, so knowing whether a file can be coloured costs nothing at launch.
 */
export const COLOURED_LANGUAGES: ReadonlySet<string> = new Set([
  'javascript',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'typescript',
  'ts',
  'tsx',
  'mts',
  'cts',
  'html',
  'htm',
  'svg',
  'xml',
  'css',
  'json',
  'python',
  'py',
  'pyi',
  'go',
  'yaml',
  'yml',
  'scss',
  'sass',
  'sh',
  'bash',
  'shell',
  'zsh',
  'console',
  'shell-session',
  'diff',
  'patch',
  'toml',
  'swift',
])

/**
 * Languages whose parsers are big (Rust, C/C++, Java, SQL, Markdown: about 280 kB), in a second late file
 * (highlight-more.ts) fetched only once a code block or file in one of them needs colours, so the idle fetch after
 * launch stays small.
 */
export const MORE_LANGUAGES: ReadonlySet<string> = new Set([
  'rust',
  'rs',
  'c',
  'h',
  'cpp',
  'c++',
  'cc',
  'cxx',
  'hpp',
  'hh',
  'hxx',
  'java',
  'sql',
  'markdown',
  'md',
])

const more = (language: string | undefined) => !!language && MORE_LANGUAGES.has(language.toLowerCase())

export const highlights = (language: string | undefined) =>
  !!language && (COLOURED_LANGUAGES.has(language.toLowerCase()) || MORE_LANGUAGES.has(language.toLowerCase()))

/** The language to colour a file in, from its name's extension; undefined when Kothar can't colour it. */
export function languageOfPath(path: string): string | undefined {
  const ext = path.match(/\.([^./\\]+)$/)?.[1]?.toLowerCase()
  return ext && highlights(ext) ? ext : undefined
}

const colouring = late<HighlightModule>(() => import('./highlight.ts'), { idle: true })
const colouringMore = late(() => import('./highlight-more.ts'))

/** The colouring code if it's in, else undefined. */
export const coloursIn = () => colouring.get()

/** Loads the colours now, every language's, for tests that draw coloured code without waiting. */
export const loadColours = () => Promise.all([colouring.start(), colouringMore.start()]).then(([module]) => module)

/**
 * The colouring code when it's in, else undefined, drawing again when it arrives; loads it now when `wanted`. With a
 * language from highlight-more.ts, undefined until that's in too, so a block is never coloured as plain and kept so.
 */
export function useColours(wanted: boolean, language?: string) {
  const module = colouring.use(wanted)
  const extra = colouringMore.use(wanted && more(language))
  return more(language) && !extra ? undefined : module
}

/** The text's lines as coloured runs (highlight.ts) once the colours are in; undefined until then, or for a language Kothar can't colour. */
export function useHighlightLines(text: string, language: string | undefined) {
  return useColours(highlights(language), language)?.highlightLines(text, language)
}
