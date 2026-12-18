// A toast's way to the shield's Allow all confirm for one chat. The reducer (state.ts) only knows the chat's id, so the
// toast's button calls whatever the app handed in here (main.tsx), which finds the chat as it is now and asks through
// the same danger confirm as the composer's shield (permission-chip.tsx chooseProfile). The button never switches
// permissions by itself.
import type { ToastAction } from '../controls.tsx'

let asker: ((chatId: string) => void) | undefined

/** Where an "Allow all…" button's press goes: the app hands in what opens the confirm for a chat. */
export function setAllowAllAsker(next?: (chatId: string) => void) {
  asker = next
}

/** The toast button that opens the Allow all confirm for chatId. */
export const allowAllAction = (chatId: string): ToastAction => ({ label: 'Allow all…', run: () => asker?.(chatId) })
