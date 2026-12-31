// The Inbox's Extensions group: a card per extension with something to download, under the cards agents wait on.
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { Button, ErrorText } from './controls.tsx'
import { InboxRowFrame, type Folded } from './inbox-row.tsx'
import { percentOf, SetupButton, SetupProgress, type SetupCard } from './setup-notice.tsx'
import { linked } from './settings/rows.tsx'
import { MUTED_WRAP } from './shared-classes.ts'

export const setupKey = ({ id }: { id: string }) => `extension\u0000${id}`

type SetupRowProps = { card: SetupCard; open: boolean; folded?: Folded; toggle: () => void; connected: boolean; send: (m: ClientMessage) => void }

/**
 * An extension's download as one Inbox row, opening to what it's for and its buttons. What it says while downloading
 * and what it said before share one place, as tall as the taller, so starting or stopping one moves nothing.
 */
export function SetupRow({ card, open, folded, toggle, connected, send }: SetupRowProps) {
  const { id, name, setup, setupNotice } = card
  const { failed, needed, line } = setupNotice
  const update = setupNotice.why === 'outdated'
  const verb = update ? 'Updating' : 'Downloading'
  const downloading = setup.status === 'installing'
  const error = !downloading && setup.error
  const layer = (shown: boolean) => `flex flex-col gap-4 pt-6 [grid-area:1/1] ${shown ? '' : 'invisible'}`
  return (
    <InboxRowFrame id={setupKey(card)} head={name} line={downloading ? `${verb}… ${percentOf(card) ?? ''}` : line} open={open} toggle={toggle} folded={folded}>
      <div className="grid min-h-64">
        <div className={layer(!downloading && !error)}>
          {needed && <p className="text-sm wrap-break-word">{needed}</p>}
          <p className={MUTED_WRAP}>{update ? 'A newer version may fix it.' : linked(setup.description)}</p>
        </div>
        <div className={layer(downloading)}>
          <SetupProgress extension={card} verb={verb} />
        </div>
        <div role="status" className={layer(!!error)}>
          {error && <ErrorText>{error}</ErrorText>}
        </div>
      </div>
      <div className="flex min-h-control flex-wrap items-center gap-8">
        <SetupButton extension={card} connected={connected} send={send} words={failed ? 'Try again' : update ? 'Update' : 'Download'} />
        {!downloading && setup.status !== 'checking' && (
          <Button variant="ghost" disabled={!connected} onClick={() => send({ type: 'extension.setup.notNow', extensionId: id })}>
            Not now
          </Button>
        )}
      </div>
    </InboxRowFrame>
  )
}

/** What a card folds to once it goes, or nothing when its extension was turned off. */
export function goneWords(card: SetupCard, extensions: ExtensionInfo[]) {
  const now = extensions.find((e) => e.id === card.id)
  if (!now?.enabled) return undefined
  // One that was out of date is ready either way: only the end of an update makes that news.
  const done = now.setup?.status === 'ready' && (card.setupNotice.why === 'missing' || card.setup.status === 'installing')
  return done ? 'Ready' : 'Hidden until it’s needed'
}
