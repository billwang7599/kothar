import { EmptyState } from '../empty-state.tsx'
import { PaletteHint } from '../key-hints.tsx'
import { usePathsShown } from '../paths.ts'
import { folderName } from '../state.ts'

type EmptyChatProps = {
  name: string
  // The folder each message starts in (undefined: the space's own, which Kothar makes). The engine isn't named: the model picker shows it.
  folder?: string
}

/** Words the empty chat says, kept here so tests and docs read the same ones. */
export const EMPTY_WORDS = {
  space: (name: string) => `What should we work on in ${name}?`,
  // With no folder of the user's: true of every space (core.ts workDirOf), and the header's button already adds one.
  own: 'Files are kept in this space’s own folder.',
} as const

/**
 * What a chat with no messages yet says, calmly: the message box does the rest (PATTERNS.md → Empty chats). It asks what
 * to work on, over one quieter line on where agents work. In a space with a folder,
 * where a coder is likely, the one key that reaches everything else too.
 */
export function EmptyChat({ name, folder }: EmptyChatProps) {
  const paths = usePathsShown()
  return (
    <EmptyState
      data="empty-chat"
      className="text-sm"
      title={EMPTY_WORDS.space(name)}
      line={
        folder ? (
          <>
            Agents work in <span className="font-mono wrap-anywhere">{paths.header ? folder : folderName(folder)}</span>.
          </>
        ) : (
          EMPTY_WORDS.own
        )
      }
    >
      {folder && <PaletteHint />}
    </EmptyState>
  )
}
