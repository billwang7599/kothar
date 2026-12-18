import { Button } from '../controls.tsx'
import { EmptyState } from '../empty-state.tsx'
import { KeyHints } from '../key-hints.tsx'
import { usePathsShown } from '../paths.ts'
import { runShortcut } from '../shortcuts.ts'
import { folderName } from '../state.ts'
import { CHIP, HOME_STARTERS, SPACE_STARTERS, StarterChips } from './starters.tsx'
import { SuggestedExtensions, type SuggestedExtensionsProps } from './suggested-extensions.tsx'

type EmptyChatProps = {
  chatId: string
  name: string
  home: boolean
  // The folder each message starts in (undefined: a scratch folder). The engine isn't named: the model picker shows it.
  folder?: string
  canAttach: boolean
  connected: boolean
  /** Offered in a space with no folder: adds one to its context. */
  addFolder?: () => void
  /** Home: sends a starter question as it's clicked. */
  ask?: (text: string) => void
  /** Home: a few community extensions to start with, each with a switch; undefined while the Marketplace is off. */
  suggestions?: SuggestedExtensionsProps
}

/** What a chat with no messages yet says: one sentence on where messages go, one thing to do, and (in a space) the keys worth knowing. */
export function EmptyChat({ chatId, name, home, folder, canAttach, connected, addFolder, ask, suggestions }: EmptyChatProps) {
  const paths = usePathsShown()
  return (
    <EmptyState
      data="empty-chat"
      // Home is the house; a space with a folder is its folder; one without is a plain chat.
      icon={home ? 'home' : folder ? 'folder' : 'chat'}
      title={home ? `Ask ${name} anything.` : `Start working in ${name}`}
      line={
        home ? (
          'Including how Kothar works. For work in a project, make a space.'
        ) : (
          <>
            Agents work in{' '}
            {folder ? (
              <span className="font-mono text-sm wrap-anywhere">{paths.header ? folder : folderName(folder)}</span>
            ) : (
              'a scratch folder'
            )}
            .
          </>
        )
      }
    >
      {home ? (
        // Round, like the starters under it: one empty state never mixes button shapes (PATTERNS.md → Empty states).
        <button type="button" className={`mt-8 ${CHIP}`} disabled={!connected} onClick={() => runShortcut('newSpace')}>
          New space…
        </button>
      ) : (
        <>
          {canAttach && <span>Drop files here to attach them.</span>}
          {addFolder && !folder && (
            <Button size="small" className="mt-8" disabled={!connected} onClick={addFolder}>
              Add a folder…
            </Button>
          )}
        </>
      )}
      {/* A few things to ask. Home's are whole questions, asked on a click (never on their own); a space's go in the box,
          unsent, and need a folder to look in. */}
      {(home || folder) && (
        <StarterChips
          chatId={chatId}
          starters={home ? HOME_STARTERS : SPACE_STARTERS}
          disabled={!connected}
          className="mt-12"
          onPick={home && ask ? (starter) => ask(starter.prompt) : undefined}
        />
      )}
      {/* Home's first welcome (an empty Home, so never again once it has messages): community extensions, so a new user
          learns the Marketplace is there. */}
      {home && suggestions && <SuggestedExtensions {...suggestions} />}
      {/* The keys come once a space exists: in its empty chat, not on Home or the setup screen. */}
      {!home && <KeyHints className="mt-16" />}
    </EmptyState>
  )
}
