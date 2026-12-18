import { lateView } from './late.ts'
import type { EditorProps } from './markdown-editor-view.tsx'

/**
 * The Markdown editor (markdown-editor-view.tsx), loaded late (late.ts): CodeMirror, its Markdown parser and KaTeX are
 * a large share of the window's code, and only notes need them. It's fetched once the window is idle after launch, so a
 * note almost always opens with it already in; until then the note's place stays empty, laid out as the editor's.
 */
export const MarkdownEditor = lateView<EditorProps>(
  () => import('./markdown-editor-view.tsx').then(({ MarkdownEditor }) => MarkdownEditor),
  { fallback: () => <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-8" />, idle: true },
)
