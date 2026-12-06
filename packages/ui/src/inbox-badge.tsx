import { Button, CountBadge, Hint } from './controls.tsx'
import { inboxLabel, toggleInbox, useWaiting } from './inbox.ts'
import { PanelIcon } from './panel-icons.tsx'
import { Keys } from './shortcuts-page.tsx'
import { useBindings } from './shortcuts.ts'

/**
 * The Inbox's button, in the top bar of every chat (and of the window with no chat open), just before the right
 * sidebar's toggle and in its style: opens and closes the Inbox popup, with the count of cards waiting on it. Its name
 * and keys are in its hint. It never shrinks; the usage and account picker beside it give way first.
 */
export function InboxButton() {
  const waiting = useWaiting()
  const keys = useBindings().inbox ?? null
  return (
    <Hint
      text={
        <span className="flex items-center gap-8">
          Inbox {keys && <Keys binding={keys} />}
        </span>
      }
    >
      <span className="relative flex shrink-0" data-inbox-button>
        <Button
          variant="ghost"
          size="icon"
          className="grid place-items-center"
          aria-label={inboxLabel(waiting)}
          aria-haspopup="dialog"
          onClick={toggleInbox}
        >
          <PanelIcon icon="inbox" title="Inbox" />
        </Button>
        <CountBadge count={waiting} data-inbox-count />
      </span>
    </Hint>
  )
}
