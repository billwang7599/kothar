// What the window shows with no space open: while it loads, a word on that; once loaded, the empty state (DESIGN.md,
// Voice; PATTERNS.md, Empty states): one line saying what's missing, one quiet line saying what fills it, and the one
// button that fills it. Import from your setup is a step away, in New space… itself and in ⌘P.
import { Button, CHAT_NOUN } from './controls.tsx'
import { EmptyState } from './empty-state.tsx'

export const NO_SPACE = {
  title: `No ${CHAT_NOUN.one} open`,
  hint: `A ${CHAT_NOUN.one} is a folder you work in, with its own agent and history.`,
}

type Props = { loaded: boolean; connected: boolean; newSpace: () => void }

export function NoSpaceOpen({ loaded, connected, newSpace }: Props) {
  if (!loaded)
    return (
      <div className="m-auto p-24 text-center" data-no-space>
        <strong className="text-body font-semibold text-text">{connected ? 'Loading…' : 'Connecting to the core…'}</strong>
      </div>
    )
  return (
    <EmptyState data="no-space" icon="folder" title={NO_SPACE.title} line={NO_SPACE.hint} className="max-w-420">
      <Button variant="primary" className="mt-16" disabled={!connected} onClick={newSpace}>
        New {CHAT_NOUN.one}…
      </Button>
    </EmptyState>
  )
}
