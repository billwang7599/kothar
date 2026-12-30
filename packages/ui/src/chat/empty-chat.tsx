import { EmptyState } from '../empty-state.tsx'
import { PaletteHint } from '../key-hints.tsx'
import { onPairedDevice } from '../paired-device.ts'
import { usePathsShown } from '../paths.ts'
import { folderName } from '../state.ts'
import { HOME_STARTERS, StarterChips } from './starters.tsx'
import { SuggestedLine, type SuggestedExtensionsProps } from './suggested-extensions.tsx'

type EmptyChatProps = {
  chatId: string
  name: string
  home: boolean
  // The folder each message starts in (undefined: a scratch folder). The engine isn't named: the model picker shows it.
  folder?: string
  connected: boolean
  /** Home: sends a starter question as it's clicked. */
  ask?: (text: string) => void
  /**
   * The chat can't run (no engine is on, or its model can't run), so a question would only fail: the starters wait, as
   * the message box does, and the note in its place says what to do.
   */
  cantRun?: boolean
  /** Home: a few community extensions to start with; undefined while the Marketplace is off or setup dealt with them. */
  suggestions?: SuggestedExtensionsProps
}

/** Words the empty chat says, kept here so tests and docs read the same ones. */
export const EMPTY_WORDS = {
  home: (name: string) => `Ask ${name} anything.`,
  space: (name: string) => `What should we work on in ${name}?`,
  scratch: 'Agents work in a scratch folder. Pick your own with the folder button above.',
  // On a paired device, which can't add a folder.
  scratchOnly: 'Agents work in a scratch folder.',
} as const

/**
 * What a chat with no messages yet says, calmly: the message box does the rest (PATTERNS.md → Empty chats). Home is
 * one greeting line and a few quiet questions to ask (and, for a new user, the community extensions to try); a space
 * asks what to work on, over one quieter line on where agents work and the one key that reaches everything else.
 */
export function EmptyChat({ chatId, name, home, folder, connected, ask, cantRun = false, suggestions }: EmptyChatProps) {
  const paths = usePathsShown()
  if (home)
    return (
      <EmptyState data="empty-chat" title={EMPTY_WORDS.home(name)}>
        {/* Whole questions, asked on a click (never on their own). */}
        <StarterChips chatId={chatId} starters={HOME_STARTERS} disabled={!connected || cantRun} className="mt-12" onPick={ask ? (starter) => ask(starter.prompt) : undefined} />
        {/* Home's first welcome only (an empty Home, while setup hasn't dealt with extensions): so a new user learns the
            Marketplace is there, without a panel of switches on the first screen. */}
        {suggestions && <SuggestedLine extensions={suggestions.extensions} />}
      </EmptyState>
    )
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
