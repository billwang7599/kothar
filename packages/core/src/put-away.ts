// Spaces archived in Kothar 0.6.3 or before. Kothar no longer archives: such a space opens as any other, where its date
// puts it. Its chat.json goes on saying it's archived (and pinned, if it was), so going back to 0.6.3 shows it as it was
// left, until the user writes to it or pins it here.
import type { ChatInfo } from './shared.ts'

/** A chat's info as it's read: one saved as archived opens like the rest. */
export function takenOut(info: ChatInfo): ChatInfo {
  if (info.archived !== true) return { ...info, archived: false }
  const { pinned, ...rest } = info
  return { ...rest, archived: false, putAway: { archived: true, ...(pinned && { pinned }) } }
}

/** The info as it's saved. */
export const asLeft = ({ putAway, ...info }: ChatInfo): ChatInfo => ({ ...info, ...putAway })
