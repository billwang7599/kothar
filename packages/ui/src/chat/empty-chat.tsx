import { Button } from '../controls.tsx'
import { KeyHints } from '../key-hints.tsx'
import { usePathsShown } from '../paths.ts'
import { runShortcut } from '../shortcuts.ts'
import { folderName } from '../state.ts'

type EmptyChatProps = {
  name: string
  home: boolean
  // The engine's display name, and the folder each message starts in (undefined: a scratch folder).
  engine: string
  folder?: string
  canAttach: boolean
  connected: boolean
  /** Offered in a space with no folder: adds one to its context. */
  addFolder?: () => void
}

/** What a chat with no messages yet says: one sentence on where messages go, one thing to do, and (in a space) the keys worth knowing. */
export function EmptyChat({ name, home, engine, folder, canAttach, connected, addFolder }: EmptyChatProps) {
  const paths = usePathsShown()
  return (
    <div className="m-auto flex max-w-480 min-w-0 flex-col items-center gap-4 p-24 text-center text-muted" data-empty-chat>
      {home ? (
        <>
          <strong className="text-body font-semibold text-text">Ask {name} anything.</strong>
          <span>For work in a project, make a space.</span>
          <Button size="small" className="mt-8" disabled={!connected} onClick={() => runShortcut('newSpace')}>
            New space…
          </Button>
        </>
      ) : (
        <>
          <strong className="text-body font-semibold wrap-anywhere text-text">Start working in {name}</strong>
          <span>
            Each message starts {engine} in{' '}
            {folder ? (
              <span className="font-mono text-sm wrap-anywhere">{paths.header ? folder : folderName(folder)}</span>
            ) : (
              'a scratch folder'
            )}
            .
          </span>
          {canAttach && <span>Drop files here to attach them.</span>}
          {addFolder && !folder && (
            <Button size="small" className="mt-8" disabled={!connected} onClick={addFolder}>
              Add a folder…
            </Button>
          )}
        </>
      )}
      {/* The keys come once a space exists: in its empty chat, not on Home or in Get started. */}
      {!home && <KeyHints className="mt-16" />}
    </div>
  )
}
