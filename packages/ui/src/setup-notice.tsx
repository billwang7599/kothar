// An extension's extra download, as the window tells the user of it: the cards the Inbox lists, and the question right
// after they turn it on. The core decides when (core setup-notices.ts); this says it. Small, as it's in launch code: the
// cards themselves are the Inbox's (inbox-extensions.tsx).
import type { ClientMessage, ExtensionInfo, SetupNotice, SetupState } from '@kothar/core/shared'
import { Button, Meter, showToast, type ToastItem } from './controls.tsx'
import { openInbox } from './inbox-shown.ts'
import { MUTED_WRAP } from './shared-classes.ts'

/** An extension with something to download that the user should hear of. */
export type SetupCard = ExtensionInfo & { setup: SetupState; setupNotice: SetupNotice }

export const setupCards = (extensions: readonly ExtensionInfo[]) => extensions.filter((e): e is SetupCard => !!e.setup && !!e.setupNotice)

/** Whether the Inbox's row gets its quiet mark: a card the user hasn't seen. */
export const setupUnseen = (extensions: readonly ExtensionInfo[]) => extensions.some((e) => e.setupNotice?.unseen)

/**
 * The question once the user turned an extension on and its check found something missing, drawn with the toasts, above
 * any popup it was turned on from. It isn't a second dialog, and it stays until answered; unanswered, the Inbox has it.
 */
export function setupQuestion(extensions: readonly ExtensionInfo[], send: (m: ClientMessage) => void): ToastItem | undefined {
  const at = extensions.findIndex((e) => e.setup && e.setupNotice?.ask)
  if (at < 0) return undefined
  const { id, name, setup } = extensions[at] as SetupCard
  return {
    // Below the window's own toasts' ids, which count up from 0.
    id: -1 - at,
    kind: 'info',
    message: `${name} also needs ${setup.summary ?? 'an extra download'}`,
    ...(!setup.summary && { detail: setup.description }),
    action: {
      label: 'Download',
      run: () => {
        send({ type: 'extension.install', extensionId: id })
        showToast({ message: `Downloading what ${name} needs`, action: { label: 'Show progress', run: openInbox } })
      },
    },
    decline: { label: 'Not now', run: () => send({ type: 'extension.setup.notNow', extensionId: id }) },
  }
}

/** "42%", once the download says how far it is. */
export const percentOf = ({ setup }: ExtensionInfo) => (setup?.progress === undefined ? undefined : `${Math.round(setup.progress * 100)}%`)

/** How far a download is, for its Inbox card and its page in Settings. verb: "Installing", "Downloading" or "Updating". */
export function SetupProgress({ extension, verb }: { extension: ExtensionInfo; verb: string }) {
  const { name, setup } = extension
  return (
    <div className="flex flex-col gap-6">
      <Meter value={setup?.progress ?? 0} role="progressbar" label={`${verb} ${name}`} valueText={percentOf(extension)} />
      <p className={MUTED_WRAP}>{setup?.progressText ?? `${verb}…`}</p>
    </div>
  )
}

type SetupButtonProps = { extension: ExtensionInfo; connected: boolean; send: (m: ClientMessage) => void; words: string }

/** Starts the download, by `words`, or stops it. One button throughout, so it keeps focus as its words change. */
export function SetupButton({ extension: { id, setup }, connected, send, words }: SetupButtonProps) {
  const busy = setup?.status === 'installing'
  const checking = setup?.status === 'checking'
  return (
    <Button
      variant={busy ? 'default' : 'primary'}
      disabled={!connected || checking}
      // A double-click's second click changes nothing.
      onClick={(e) => e.detail < 2 && send({ type: busy ? 'extension.cancelInstall' : 'extension.install', extensionId: id })}
    >
      {busy ? 'Cancel' : checking ? 'Checking…' : words}
    </Button>
  )
}
