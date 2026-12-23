import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ClientMessage, PanelTab } from '@kothar/core/shared'
import { canReturnTo, focusOpenComposer, wantComposerFocus } from './composer-focus.ts'
import { Button, escapeClaimed, Hint, MOTION, onToast, returnFocus, tabToToasts } from './controls.tsx'
import { PanelIcon } from './panel-icons.tsx'
import { revealLater } from './reveal.ts'
import { ActionsScope } from './actions-list.tsx'
import { ExtensionViewer } from './extension-viewer.tsx'
import { whileStale } from './extension-links.ts'
import { choosePanelTab, currentDock, currentPopup, extensionTabId, openDock, openPopup, panelOverDock, usePopup } from './panel-tab.ts'
import { clampPopup, type PopupSize, POPUP_DEFAULT_WIDTH, POPUP_MIN, POPUP_MARGIN, POPUP_STEP, POPUP_TOP, resetPopupSize, setPopupSize, usePopupSize } from './popup-size.ts'
import { conflictsOf, normalize, parseBinding, refusal, registerShortcut, shortcutActions, type ShortcutHandlers } from './shortcuts.ts'
import type { TabEntry } from './panel-tabs.tsx'
import type { Side, SideItem } from './panel-sides.ts'
import { panelKey, type State } from './state.ts'
import { rememberExtensionIcons } from './panel-icons.tsx'
import { rememberPanelIcons } from './icon-visibility.ts'
import { PANEL_HEAD, TITLE_TRUNCATE } from './shared-classes.ts'
import { BY_FINGER, usePhone } from './layout.ts'
import { POPUP_INSET } from './viewport.ts'

/**
 * What extension panels add outside the right sidebar (ExtensionPanel in @kothar/extension-api): popups over the chat,
 * their keys in the shortcut registry, and launchers in the left sidebar. Each belongs to the chat that's open.
 */

/** Widen or maximise (arrows out), and back (arrows in), for the dock's and a popup's header button. */
export function GrowIcon({ grown }: { grown: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      {grown ? (
        <path d="M6.5 2v4.5H2M9.5 14V9.5H14M2 2l4.5 4.5M14 14L9.5 9.5" />
      ) : (
        <path d="M10 2h4v4M6 14H2v-4M14 2L9 7M2 14l5-5" />
      )}
    </svg>
  )
}

const isPopup = (panel: PanelTab) => panel.placement === 'popup'

// Popups and docks the user just opened from a launcher or keys: their first draw tells the extension
// (ExtensionPanel.onOpen). Anything else that opens one (host.showPanel, a row's or button's popup) leaves no mark.
const userOpened = new Set<string>()
/** Whether the user just opened this popup or dock from its launcher or keys; asking clears it. */
export function takeUserOpened(id: string) {
  return userOpened.delete(id)
}

/**
 * Asks the core for a popup's or dock's view while it shows (marked opened when the user just opened it), and tells it
 * when it stops: closed, or showing another, Kothar may stop its extension for idling again (a lost connection says so
 * itself).
 */
export function usePanelAsked(chatId: string, extension: string | undefined, id: string | undefined, place: 'popup' | 'dock', connected: boolean, send: (m: ClientMessage) => void) {
  useEffect(() => {
    if (!connected || !extension || !id) return
    send({ type: 'extension.panel.get', chatId, extension, panel: id, place, ...(takeUserOpened(extensionTabId(extension, id)) && { opened: true as const }) })
    return () => send({ type: 'extension.panel.close', chatId, extension, panel: id, place })
  }, [chatId, connected, extension, id, place, send])
}

/** Tests: forgets every "just opened" mark and closes the popup, so the next test's first view request starts clean. */
export function resetPopupsForTests() {
  userOpened.clear()
  openPopup(null)
}

/** What opening a panel does, by where it shows: a popup opens, a dock slides in beside the chat, a tab shows. */
function opener(panel: PanelTab, showTab: (side: Side) => void, toggle: boolean) {
  const id = extensionTabId(panel.extension, panel.id)
  if (panel.placement === 'popup') {
    return () => {
      const next = toggle && currentPopup() === id ? null : id
      if (next && currentPopup() !== id) userOpened.add(id)
      openPopup(next)
    }
  }
  if (panel.placement === 'dock') {
    return () => {
      const dock = currentDock()
      if (dock.open !== id) {
        userOpened.add(id)
        return openDock(id)
      }
      // Behind the right sidebar, it comes back to the front; in front, a toggle closes it.
      if (dock.panel) return panelOverDock(false)
      if (toggle) openDock(null)
    }
  }
  // A tab shows in whichever sidebar the user keeps it (panel-sides.ts), and that sidebar opens.
  return () => showTab(choosePanelTab(id))
}

/** A panel's keys out of the box: the ones it asks for, unless they're not a shortcut or another action has them. */
export function panelDefaultKeys(id: string, asked: string | undefined): string | null {
  if (!asked || !parseBinding(asked) || refusal(asked)) return null
  const keys = normalize(asked)
  // Another action's default or the user's binding for it: the panel never takes keys from something already there.
  const taken = shortcutActions().some((a) => a.id !== id && a.defaultKeys && normalize(a.defaultKeys) === keys)
  return taken || conflictsOf(id, keys).length ? null : keys
}

/**
 * Puts each panel with keys in the shortcut registry (as `extension:<extension>/<panel>`, remappable in Settings →
 * Shortcuts), and returns the handlers that run them: a popup or a dock opens or closes, a tab shows in the right
 * sidebar.
 */
export function usePanelShortcuts(panels: PanelTab[], showTab: (side: Side) => void): ShortcutHandlers {
  const wanted = panels.filter((p) => p.shortcut)
  const signature = wanted.map((p) => `${extensionTabId(p.extension, p.id)}\n${p.title}\n${p.shortcut}`).join('\n\n')
  useEffect(() => {
    for (const panel of wanted) {
      const id = extensionTabId(panel.extension, panel.id)
      const label = `Open ${panel.title}`
      const existing = shortcutActions().find((a) => a.id === id)
      // Registered once with the keys it got then, so another chat drawing the same panel doesn't move them.
      if (existing?.label === label) continue
      registerShortcut({ id, label, defaultKeys: existing?.defaultKeys ?? panelDefaultKeys(id, panel.shortcut) })
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- by signature: the panels array is new on every message
  }, [signature])
  return Object.fromEntries(
    wanted.map((panel) => {
      return [extensionTabId(panel.extension, panel.id), opener(panel, showTab, true)]
    }),
  )
}

/** Opens a panel as its launcher does, so it knows the user opened it. */
export const openFromLauncher = (panel: PanelTab) => opener(panel, () => {}, false)()

/**
 * A sidebar's movable icons as its tab row draws them: a tab shows its panel; a launcher opens its panel (a popup), with
 * its keys on hover, as its row in the sidebar did.
 */
export function sideEntries(items: SideItem[], panels: PanelTab[], keys: Record<string, string | null>): TabEntry[] {
  return items.map((item) => {
    const panel = item.kind === 'launcher' ? panels.find((p) => extensionTabId(p.extension, p.id) === item.id) : undefined
    return {
      id: item.id,
      label: item.label,
      ...(item.icon && { icon: item.icon }),
      movable: true,
      // A launcher opens a popup or a dock, never a tab, so no sidebar needs showing.
      ...(panel && { open: () => openFromLauncher(panel), keys: keys[item.id] ?? null }),
    }
  })
}

type PopupProps = {
  chatId: string
  panels: PanelTab[]
  panelViews: State['panelViews']
  connected: boolean
  send: (m: ClientMessage) => void
}

/**
 * The open chat's popup panel that's open, if any, in the popup frame. Once its view has drawn, focus goes to the field
 * the extension marked autofocus (a search box's, ExtensionView 'search'), unless something in it took focus already
 * (an editor's autofocus).
 */
export function ExtensionPopup({ chatId, panels, panelViews, connected, send }: PopupProps) {
  const open = usePopup()
  useEffect(() => {
    rememberExtensionIcons(panels)
    // So Settings → Appearance → Icons lists them, with or without a chat open.
    rememberPanelIcons(panels)
  }, [panels])
  const panel = panels.find((p) => isPopup(p) && extensionTabId(p.extension, p.id) === open)
  const extension = panel?.extension
  const id = panel?.id
  const tabId = panel && extensionTabId(panel.extension, panel.id)
  const content = useRef<HTMLDivElement>(null)
  usePanelAsked(chatId, extension, id, 'popup', connected, send)
  const shown = panel && panelViews?.[panelKey(chatId, panel.extension, panel.id)]
  const view = shown?.view
  // Once the view is there, its autofocus field takes focus, while nothing else in the popup has it.
  useEffect(() => {
    const root = content.current
    if (!root || !view) return
    const active = document.activeElement
    if (active !== root && active !== document.body && active !== null) return
    root.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  }, [view, tabId])
  // ⌘K and the Actions' own keys work while focus is anywhere in the popup: its keys reach the scope through the portal.
  return (
    <ActionsScope>
      {/* Holding only an empty state (Memory with nothing summarized), it's the small sheet the empty Inbox is. */}
      <PopupFrame id={tabId} title={panel?.title} chatId={chatId} content={content} full={panel?.size === 'full'} compact={view?.type === 'empty'}>
        {panel && (
          <PaneView
            shown={shown}
            name={panel.title}
            extension={panel.extension}
            panel={{ chatId, id: panel.id, place: 'popup', send }}
            showMessage={(entry) => {
              revealLater({ chatId, entry })
              openPopup(null)
            }}
          />
        )}
      </PopupFrame>
    </ActionsScope>
  )
}

type PopupFrameProps = {
  // The open popup's id (its size is kept under it), or undefined while closed.
  id: string | undefined
  title: string | undefined
  // The chat whose message box takes focus on close when what had it is gone.
  chatId?: string
  content?: React.RefObject<HTMLDivElement | null>
  // Read on close: true when the popup handed focus somewhere itself, so it isn't put back.
  focusTaken?: () => boolean
  // Read as it opens: what takes focus first (the Inbox's first row), instead of the popup itself.
  firstFocus?: () => HTMLElement | null | undefined
  // What closing does (×, Esc, a click outside): an extension's popup closes the open popup; Settings and the
  // Marketplace, which keep their own open state, pass their own (Settings asks first about unsaved text).
  onClose?: () => void
  // Header actions beside maximise and close, as icon buttons (refresh, ⋯).
  actions?: React.ReactNode
  // Fills the window but a narrow margin (ExtensionPanel.size 'full'): no resize corner or maximise, and Esc closes it.
  full?: boolean
  // Holding only an empty state (the empty Inbox): a small sheet sized to its content, high in the window like
  // Spotlight, with no resize corner or maximise. It takes its usual size again once there's something in it.
  compact?: boolean
  // As tall as what's in it, up to its usual height (the Inbox with a few rows), unless the user sized or maximised it:
  // its top and width stay, so a row opening grows it downward and nothing moves under the pointer.
  fit?: boolean
  children: React.ReactNode
}

/**
 * The window popups open in, the extensions' and the Inbox's: a large window over the chat. The user resizes it by its
 * corner or maximises it to fill the window, and it opens at that size next time (popup-size.ts). Esc restores a
 * maximised popup, then closes it. Opening it puts focus in the popup itself; closing it puts focus back where it was,
 * or in the message box when that's gone, unless focus has gone somewhere else since. On a phone it fills the window, clear
 * of the safe area and the keyboard as the app is, with only its ✕ (DESIGN.md → Touch); on any touch screen it has no
 * resize corner.
 */
export function PopupFrame({ id, title, chatId, content: given, focusTaken, firstFocus, onClose = () => openPopup(null), actions, full = false, compact = false, fit = false, children }: PopupFrameProps) {
  const own = useRef<HTMLDivElement>(null)
  const content = given ?? own
  const saved = usePopupSize(id)
  const phone = usePhone()
  // A full popup is always as big as the window allows, whatever size the id was left at.
  const size: PopupSize = full ? { max: true } : compact ? {} : saved
  // On a phone every popup fills the window: nothing to maximise, resize or restore.
  const fixedSize = full || compact || phone
  // Where focus was before the popup opened: read before anything in the popup can take it.
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (id) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }, [id])
  const maximise = (max: boolean) => id && setPopupSize(id, { max })
  const sized = !size.max && (size.width || size.height)
  const open = !!id && title !== undefined
  return (
    <Dialog.Root open={open} onOpenChange={(o) => o || onClose()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 z-20 bg-backdrop" {...MOTION.popup} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                ;(firstFocus?.() ?? content.current)?.focus()
              }}
              onCloseAutoFocus={(e) => {
                e.preventDefault()
                if (focusTaken?.()) return
                // Only focus that fell to the page with the popup is put back. Where the user, or a popup that took over
                // (the Marketplace opened from Settings, its search), has put it since stays.
                const active = document.activeElement
                if (active && active !== document.body && active.isConnected) return
                const back = opener.current
                if (canReturnTo(back)) returnFocus(back)
                else if (chatId) wantComposerFocus(chatId)
                // Settings and the Marketplace belong to no chat: the open one's box, not the page.
                else focusOpenComposer()
              }}
              // A press on a toast (its Undo, say) is not a press outside that closes the popup.
              onInteractOutside={(e) => onToast(e) && e.preventDefault()}
              // Tab goes on past the last control to any toasts over it, and back (tabToToasts).
              onKeyDown={tabToToasts}
              onEscapeKeyDown={(e) => {
                if (escapeClaimed(e) || !size.max || fixedSize) return
                e.preventDefault()
                maximise(false)
              }}
            >
              <m.div
                ref={content}
                tabIndex={-1}
                className={`@container fixed z-20 flex flex-col overflow-hidden bg-elevated text-text shadow-overlay outline-none ${
                  phone
                    ? 'inset-0'
                    : `rounded-xl border ${full
                    ? 'inset-16 max-[640px]:inset-8'
                    : compact
                    ? 'inset-x-0 top-[18vh] mx-auto max-h-[76vh] w-[min(440px,calc(100vw-32px))]'
                    : size.max
                    ? 'inset-8'
                    : // In a narrow window it fills nearly all of it, whatever size it was left at.
                      `inset-x-0 top-[6vh] mx-auto ${fit && !size.height ? 'max-h-[88vh]' : 'h-[88vh]'} w-[min(1080px,calc(100vw-32px))] max-[640px]:inset-8 max-[640px]:mx-0 max-[640px]:h-auto! max-[640px]:w-auto!`}`
                }`}
                style={
                  // Its own colour runs under the notch and the home bar; what's in it keeps clear of them.
                  phone
                    ? { padding: POPUP_INSET }
                    : sized
                    ? {
                        width: `min(${size.width ?? POPUP_DEFAULT_WIDTH}px, calc(100vw - ${2 * POPUP_MARGIN}px))`,
                        ...(size.height && { height: `min(${size.height}px, calc(${100 - POPUP_TOP * 100}vh - ${POPUP_MARGIN}px))` }),
                      }
                    : undefined
                }
                data-popup={id}
                data-maximised={size.max || undefined}
                data-full={full || undefined}
                data-compact={compact || undefined}
                {...MOTION.popup}
              >
                <header
                  className={PANEL_HEAD}
                  onDoubleClick={(e) => !fixedSize && e.target === e.currentTarget && maximise(!size.max)}
                >
                  {/* Not a heading: what's inside (a Settings page, a note) has its own. It names the dialog all the same. */}
                  <Dialog.Title asChild>
                    <div className={TITLE_TRUNCATE} data-popup-title>
                      {title}
                    </div>
                  </Dialog.Title>
                  {actions}
                  {!fixedSize && (
                  <Hint text={size.max ? 'Back to its own size (Esc)' : 'Fill the window'}>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="grid place-items-center"
                      aria-label={size.max ? `Restore ${title}` : `Maximise ${title}`}
                      aria-pressed={!!size.max}
                      onClick={() => maximise(!size.max)}
                    >
                      <GrowIcon grown={!!size.max} />
                    </Button>
                  </Hint>
                  )}
                  <Dialog.Close asChild>
                    <Button variant="ghost" size="icon" aria-label={`Close ${title}`}>
                      <PanelIcon icon="close" title="Close" />
                    </Button>
                  </Dialog.Close>
                </header>
                {children}
                {!size.max && !compact && !phone && !BY_FINGER && <PopupResizer id={id!} title={title!} box={content} saved={size} />}
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

/**
 * The popup's bottom-right corner, to resize it: drag it (the popup stays centred, so its width grows on both sides),
 * or focus it and use the arrows. Double-click goes back to the default size.
 */
function PopupResizer({ id, title, box, saved }: { id: string; title: string; box: React.RefObject<HTMLDivElement | null>; saved: PopupSize }) {
  const [dragging, setDragging] = useState(false)
  const windowSize = () => ({ width: innerWidth, height: innerHeight })
  // Its size on screen (the saved one may be more than the window allows), else the saved or default size.
  const measure = () => {
    const rect = box.current?.getBoundingClientRect()
    return { width: rect?.width || saved.width || POPUP_DEFAULT_WIDTH, height: rect?.height || saved.height || POPUP_MIN.height }
  }
  const resize = (width: number, height: number) => setPopupSize(id, clampPopup({ width, height }, windowSize()))
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Resize ${title}`}
      data-dragging={dragging || undefined}
      className="absolute right-0 bottom-0 z-10 size-16 cursor-nwse-resize rounded-br-xl text-faint transition-[color] hover:text-accent focus-visible:text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent data-dragging:text-accent"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        const start = { x: e.clientX, y: e.clientY, ...measure() }
        setDragging(true)
        const body = document.body.style
        const saved = { userSelect: body.userSelect, cursor: body.cursor }
        body.userSelect = 'none'
        body.cursor = 'nwse-resize'
        const onMove = (m: PointerEvent) => resize(start.width + 2 * (m.clientX - start.x), start.height + (m.clientY - start.y))
        const onUp = () => {
          setDragging(false)
          Object.assign(body, saved)
          removeEventListener('pointermove', onMove)
          removeEventListener('pointerup', onUp)
          removeEventListener('pointercancel', onUp)
        }
        addEventListener('pointermove', onMove)
        addEventListener('pointerup', onUp)
        addEventListener('pointercancel', onUp)
      }}
      onDoubleClick={() => resetPopupSize(id)}
      onKeyDown={(e) => {
        const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
        const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
        if (!dx && !dy) return
        e.preventDefault()
        const now = measure()
        resize(now.width + dx * POPUP_STEP, now.height + dy * POPUP_STEP)
      }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
        <path d="M13 7l-6 6M13 11l-2 2" />
      </svg>
    </div>
  )
}

/** A popup's or dock's content: the panel's view, scrolling, padded as its header is (never under 12, DESIGN.md). */
export function PaneView({ shown, name, ...props }: { shown?: State['panelViews'][string]; name?: string } & Pick<ComponentProps<typeof ExtensionViewer>, 'extension' | 'panel' | 'showMessage'>) {
  return (
    <div className="pane-content flex min-h-0 flex-1 flex-col overflow-y-auto p-16 @max-[360px]:p-12" {...whileStale(shown?.stale)}>
      <ExtensionViewer {...props} view={shown?.view} error={shown?.error} name={name} />
    </div>
  )
}
