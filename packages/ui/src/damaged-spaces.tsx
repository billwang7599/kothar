import type { ClientMessage, DamagedSpace } from '@kothar/core/shared'
import { Menu, type MenuItem } from './menu.tsx'
import { GLIDE_ROW } from './hover-glide.tsx'
import { onPairedDevice } from './paired-device.ts'
import { isMac } from './shortcuts.ts'

/**
 * One row per damaged space, under the spaces: its name, muted, and "Couldn't open". Not amber or red: nothing is lost
 * and nothing waits, the folder is kept as it was. A click opens what the user can do: try again once they've put back
 * or fixed its files, or see its folder.
 */
export function DamagedSpaceRows({ spaces, connected, send }: { spaces: readonly DamagedSpace[]; connected: boolean; send: (m: ClientMessage) => void }) {
  if (!spaces.length) return null
  const offline = !connected && 'Lost connection to Kothar'
  return (
    <div role="group" aria-label="Spaces that couldn’t open" className="flex flex-col gap-1" data-damaged-spaces>
      {spaces.map((space) => {
        const items: MenuItem[] = [
          {
            label: 'Try again',
            hint: 'Once you’ve put back or fixed its files',
            disabled: offline,
            run: () => send({ type: 'chat.reopen', chatId: space.id }),
          },
          ...(onPairedDevice()
            ? []
            : [{
                label: isMac() ? 'Show in Finder' : 'Show in folder',
                disabled: offline,
                run: () => send({ type: 'reveal', path: space.dir }),
              }]),
        ]
        return (
          <Menu key={space.id} items={items} hint="Its saved files are damaged. Nothing was deleted.">
            <button
              type="button"
              className={`flex h-control w-full min-w-0 shrink-0 items-center gap-8 rounded pr-8 pl-8 text-left whitespace-nowrap text-muted hover:text-text data-[state=open]:bg-raised/50 data-[state=open]:text-text`}
              {...GLIDE_ROW}
              aria-description={space.reason}
              data-damaged-space={space.id}
            >
              {/* The dot's slot, empty, so the name lines up with the spaces above. */}
              <span aria-hidden className="size-7 shrink-0" />
              <span className="min-w-[2.5em] truncate">{space.name}</span>
              {/* Whole, never cut: it's what the row is there to say. The name shortens instead. */}
              <span className="ml-auto shrink-0 pl-4 text-xs text-faint">Couldn’t open</span>
            </button>
          </Menu>
        )
      })}
    </div>
  )
}
