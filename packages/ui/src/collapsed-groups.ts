import { savedSet } from './saved-store.ts'

/**
 * Sidebar groups of spaces the user collapsed, by group id. Expanded by default; kept in localStorage like the other
 * sidebar preferences (folded subagents, widths), since it's about this window's view, not the spaces themselves.
 */
const groups = savedSet('kothar.collapsedGroups')

export const collapseGroup = groups.set
/** The collapsed groups now, outside React (keyboard navigation). */
export const collapsedGroups = groups.get
/** Rereads the saved choice, for tests that clear storage. */
export const reloadCollapsed = groups.reload
export const useCollapsedGroups = groups.useValue
