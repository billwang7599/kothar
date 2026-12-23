// Extensions' buttons in the chat header (ExtensionPanel placement 'header'), such as Bookmarks: one icon-only button
// each, whose popover draws the panel's view under it. It asks for the view as it opens (in the click, not an effect),
// and closes when something in it jumps to a message (a row whose action calls host.openChat, or a quoted message).
import { useCallback, useRef, useState } from 'react'
import { m } from 'motion/react'
import { Popover } from 'radix-ui'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { Button, Hint, MOTION } from '../controls.tsx'
import { ExtensionViewer } from '../extension-viewer.tsx'
import { whileStale } from '../extension-links.ts'
import { PanelIcon } from '../panel-icons.tsx'
import { onReveal, revealLater } from '../search.tsx'
import { panelKey, type State } from '../state.ts'

export const isHeaderPanel = (panel: PanelTab) => panel.placement === 'header'

type Props = {
  chatId: string
  panel: PanelTab
  panelViews?: State['panelViews']
  connected: boolean
  send: (m: ClientMessage) => void
}

export function HeaderPanelButton({ chatId, panel, panelViews, connected, send }: Props) {
  const [open, setOpen] = useState(false)
  const [hinted, setHinted] = useState(false)
  // While open, a jump to a message anywhere (host.openChat or a quote) closes it, so the message shows unhidden.
  const stopListening = useRef<(() => void) | undefined>(undefined)
  const { extension, id } = panel
  // And when its popover goes (closed, or the header goes while it's open), it stops listening, and Kothar hears the
  // panel isn't shown any more, so its extension may be stopped for idling again.
  const forget = useCallback(() => () => {
    stopListening.current?.()
    stopListening.current = undefined
    send({ type: 'extension.panel.close', chatId, extension, panel: id, place: 'header' })
  }, [chatId, extension, id, send])
  const shown = panelViews?.[panelKey(chatId, extension, id)]
  const change = (next: boolean) => {
    stopListening.current?.()
    stopListening.current = undefined
    if (next) {
      if (connected) send({ type: 'extension.panel.get', chatId, extension, panel: id, place: 'header' })
      stopListening.current = onReveal(() => change(false))
    }
    setOpen(next)
  }
  return (
    <Popover.Root open={open} onOpenChange={change}>
      {/* Icon-only, so its name shows on hover (after the usual delay), and not while its popover is open. */}
      <Hint text={panel.title} open={hinted && !open} onOpenChange={setHinted}>
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="grid shrink-0 place-items-center"
            aria-label={panel.title}
            data-header-panel={`${extension}:${id}`}
          >
            <PanelIcon icon={panel.icon} title={panel.title} />
          </Button>
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Content
          align="end"
          side="bottom"
          sideOffset={4}
          collisionPadding={8}
          aria-label={panel.title}
          data-header-popover={`${extension}:${id}`}
          className="z-40 flex max-h-[min(420px,var(--radix-popover-content-available-height))] w-[min(380px,calc(100vw-16px))] flex-col overflow-hidden rounded-lg border material text-text shadow-floating outline-none"
        >
          {/* A menu-like thing, opened many times a day: an 80 ms fade, no rise (DESIGN.md, Motion). */}
          <m.div ref={forget} className="flex min-h-0 flex-col overflow-y-auto p-12" {...MOTION.menu} {...whileStale(shown?.stale)}>
            <ExtensionViewer
              extension={extension}
              view={shown?.view}
              error={shown?.error}
              name={panel.title}
              retry={() => send({ type: 'extension.panel.get', chatId, extension, panel: id, place: 'header' })}
              act={(action) => send({ type: 'extension.panel.action', chatId, extension, panel: id, action })}
              set={(key, value) => send({ type: 'extension.space.set', chatId, extension, key, value })}
              reveal={(path) => send({ type: 'reveal', path })}
              showMessage={(entry) => revealLater({ chatId, entry })}
            />
          </m.div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
