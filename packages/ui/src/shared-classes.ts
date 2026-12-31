import { BY_FINGER } from './layout.ts'
// Class strings repeated across launch files, kept once so launch JS carries each a single time (bench/perf size limit).
export const TITLE_TRUNCATE = 'min-w-0 flex-1 truncate font-semibold'
// A header's icon buttons sit 44 px apart on a touch screen, so their finger squares (touch-hit) meet without overlap.
export const PANEL_HEAD = `flex h-44 shrink-0 items-center ${BY_FINGER ? 'gap-20' : 'gap-4'} border-b pr-8 pl-16 @max-[360px]:pl-12`
export const MUTED_WRAP = 'text-sm text-muted wrap-break-word'
export const STACK_FILL = 'flex min-w-0 flex-1 flex-col gap-2'
export const ZOOM_FULL = 'block max-w-full cursor-zoom-in rounded-lg focus-visible:outline-2'
export const VIEWER_HEAD = 'flex h-40 shrink-0 items-center gap-8 border-b pr-8 pl-12'
export const ZOOM_THUMB = 'block cursor-zoom-in rounded-lg focus-visible:outline-2'
export const ROW_GAP6 = 'flex min-w-0 items-center gap-6'
export const CHANGES_CARD = 'mt-6 rounded-lg border bg-elevated p-4 shadow-raised'
export const KEY_LABEL = 'ml-6 font-sans text-sm tracking-[0.06em] text-muted'
export const MUTED_ROW = 'flex items-center gap-8 text-sm text-muted'
export const MONO_COUNT = 'shrink-0 font-mono text-xs tabular-nums'
export const FAINT_TRUNCATE = 'min-w-0 shrink-[2] truncate text-faint'
export const WRAP_ROW = 'flex min-w-0 flex-wrap items-center gap-8'
export const FAINT_COUNT = 'shrink-0 text-xs text-faint tabular-nums'
/** What waits for the user's yes: an amber edge on a faint amber fill (an approval, a question, an extension's waiting card). */
export const WAITING_LOOK = 'border border-l-3 border-permission-border border-l-amber bg-permission-bg'
export const FILL_COLUMN = 'relative flex min-h-0 flex-1 flex-col'
