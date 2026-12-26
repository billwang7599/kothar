// Above the message box: the space's folders that aren't on disk now (moved, renamed, or on a drive that isn't
// connected), so the user knows before they send that the agent can't reach them. Sending still works.
import { memo, useCallback, useSyncExternalStore } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { Button, Hint, MOTION } from '../controls.tsx'
import { folderName } from '../state.ts'
import { isLooking, onLooking } from '../unread.ts'
import { FOLDERS_TITLE, openFoldersPanel } from './space-folders.tsx'

type Props = { chatId: string; items?: ContextItem[]; connected: boolean; send: (m: ClientMessage) => void }

const none = () => 0

/** Kothar looks for the folders again as the user comes back to the window: a folder is moved in another app. */
function useLookAgain(chatId: string, on: boolean, send: Props['send']) {
  const subscribe = useCallback(() => {
    if (!on) return () => {}
    let looking = isLooking()
    return onLooking(() => {
      const before = looking
      looking = isLooking()
      if (looking && !before) send({ type: 'context.get', chatId })
    })
  }, [chatId, on, send])
  useSyncExternalStore(subscribe, none, none)
}

// A name or path in the line: whole on a line of its own when it's long, cut with … only when wider than the box.
const PIECE = 'inline-block max-w-full truncate align-bottom'

export const MissingFolders = memo(function MissingFolders({ chatId, items, connected, send }: Props) {
  const folders = (items ?? []).filter((item) => item.section === 'folders')
  useLookAgain(chatId, connected && folders.length > 0, send)
  const missing = folders.filter((item) => item.missing)
  return (
    <AnimatePresence initial={false}>
      {missing.length > 0 && (
        <m.div key="missing" {...MOTION.collapse}>
          <div className="mx-auto mb-8 flex max-w-column flex-wrap items-center gap-x-8 gap-y-2 text-sm text-muted" data-missing-folders>
            <span role="status" className="min-w-0 flex-1 basis-240">
              <Words missing={missing} />
            </span>
            <Button size="small" variant="ghost" className="shrink-0" onClick={openFoldersPanel}>
              {FOLDERS_TITLE}
            </Button>
          </div>
        </m.div>
      )}
    </AnimatePresence>
  )
})

function Words({ missing }: { missing: ContextItem[] }) {
  const pathOf = (item: ContextItem) => item.was ?? item.path
  const [first, second] = missing
  const name = (item: ContextItem) => <span className={`${PIECE} text-text`}>{folderName(item.path)}</span>
  if (!second) {
    return (
      <>
        {name(first!)} isn’t at{' '}
        <Hint text={pathOf(first!)} whenCut>
          <span className={PIECE}>{pathOf(first!)}</span>
        </Hint>{' '}
        any more
      </>
    )
  }
  const alike = new Set(missing.map((item) => folderName(item.path))).size < missing.length
  return (
    <Hint text={missing.map(pathOf).join('\n')}>
      <span tabIndex={0}>
        {alike ? `${missing.length} folders` : <>{name(first!)} and {missing.length === 2 ? name(second) : `${missing.length - 1} more folders`}</>} aren’t where they were
      </span>
    </Hint>
  )
}
