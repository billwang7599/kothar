import { createContext } from 'react'

// The extension whose view this is, so its pictures can be read from its own folders (an editor's files) and its
// buttons and Actions entries can open its popups. Its own file, so the Actions list can read it without importing
// extension-view.tsx, which imports the Actions list.
export const ExtensionIdContext = createContext<string | undefined>(undefined)
