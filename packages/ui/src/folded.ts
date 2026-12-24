import { savedSet } from './saved-store.ts'

/** Chats whose subagents are folded away in the sidebar. Unfolded by default, kept in localStorage. */
const folded = savedSet('kothar.foldedChats')

export const foldChat = folded.set
/** Rereads the saved choice, for tests that clear storage. */
export const reloadFolded = folded.reload
export const useFoldedChats = folded.useValue
