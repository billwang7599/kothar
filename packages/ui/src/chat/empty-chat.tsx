import { EmptyState } from '../empty-state.tsx'
import { PaletteHint } from '../key-hints.tsx'
import { onPairedDevice } from '../paired-device.ts'
import { usePathsShown } from '../paths.ts'
import { folderName } from '../state.ts'

type EmptyChatProps = {
  name: string
  // The folder each message starts in (undefined: a scratch folder). The engine isn't named: the model picker shows it.
  folder?: string
}

/** Words the empty chat says, kept here so tests and docs read the same ones. */
export const EMPTY_WORDS = {
  space: (name: string) => `What should we work on in ${name}?`,
  scratch: 'No folder yet, so files go in one Kothar made. Pick yours with the folder button above.',
  // On a paired device, which can't add a folder.
  scratchOnly: 'No folder yet, so files go in one Kothar made.',
} as const

/**
 * What a chat with no messages yet says, calmly: the message box does the rest (PATTERNS.md → Empty chats). It asks what
 * to work on, over one quieter line on where agents work and the one key that reaches everything else.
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
          // The folder button in the top bar is the one way to add a folder; this only points at it.
          onPairedDevice() ? EMPTY_WORDS.scratchOnly : EMPTY_WORDS.scratch
        )
      }
    >
      <PaletteHint />
    </EmptyState>
  )
}
