import { useRef, type Ref } from 'react'
import { m } from 'motion/react'
import { Dialog } from 'radix-ui'
import { Callout } from './banners.tsx'
import { Button, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { isMac } from './shortcuts.ts'

/** What a late view (late.ts) says when its code didn't load, twice: plain words, never the exception (it's logged). */
export const LATE_FAILED_TEXT = "This part of Kothar didn't load."
/** Why Try again may not be enough: the build changed under the window, and only a reload reads the new files. */
const lateFailedHint = () => `Kothar was updated? ${isMac() ? '⌘R' : 'Ctrl+R'} reloads the window`

type Props = {
  /** A small sheet over the window (a dialog's code), rather than a notice in the view's own place. */
  sheet: boolean
  /** The retry is loading. */
  trying: boolean
  retry: () => void
  /** The dialog's own close, so Close and Esc leave as they would have left the dialog. */
  close?: () => void
  /** What failed, when it isn't a late view's code (contained.tsx). */
  text?: string
}

// Never disabled while trying: a disabled button drops the keyboard's focus and its tooltip. Pressing it again joins the
// load in flight.
function TryAgain({ trying, retry, focusRef }: Pick<Props, 'trying' | 'retry'> & { focusRef?: Ref<HTMLButtonElement> }) {
  return (
    <Hint text={lateFailedHint()}>
      <Button ref={focusRef} variant="primary" aria-busy={trying || undefined} onClick={retry}>
        {trying ? 'Trying…' : 'Try again'}
      </Button>
    </Hint>
  )
}

/**
 * A late view whose code didn't load: one error notice with Try again, its tooltip pointing at ⌘R for when a new build
 * replaced the files. In the view's own place it's a Callout; for a dialog it's a small sheet like a confirm, Try again
 * focused, Close (or Esc) closing the dialog it stands in for.
 */
export function LateFailed({ sheet, trying, retry, close, text = LATE_FAILED_TEXT }: Props) {
  const tryRef = useRef<HTMLButtonElement>(null)
  const focus = useReturnFocus()
  if (!sheet) {
    return (
      <div className="p-12" data-late-failed>
        <Callout tone="error" urgent action={<TryAgain trying={trying} retry={retry} />}>
          {text}
        </Callout>
      </div>
    )
  }
  return (
    <Dialog.Root open onOpenChange={(open) => open || close?.()}>
      <Dialog.Portal>
        <Dialog.Overlay asChild>
          <m.div className="fixed inset-0 z-50 bg-backdrop" {...MOTION.popup} />
        </Dialog.Overlay>
        <Dialog.Content
          asChild
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            focus.remember()
            e.preventDefault()
            tryRef.current?.focus()
          }}
          onCloseAutoFocus={focus.restore}
        >
          <m.div
            className="fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(420px,calc(100vw-32px))] flex-col gap-16 rounded-xl border bg-elevated p-16 text-text shadow-overlay"
            role="alertdialog"
            data-late-failed
            {...MOTION.popup}
          >
            <Dialog.Title className="flex items-center gap-8 text-body leading-[1.4] before:size-7 before:shrink-0 before:rounded-full before:bg-red">
              {text}
            </Dialog.Title>
            <div className="flex justify-end gap-8">
              {close && (
                <Dialog.Close asChild>
                  <Button variant="ghost">Close</Button>
                </Dialog.Close>
              )}
              <TryAgain trying={trying} retry={retry} focusRef={tryRef} />
            </div>
          </m.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
