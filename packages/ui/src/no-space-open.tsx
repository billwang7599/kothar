// What the window shows with no space open: while it loads, a word on that; once loaded, the empty state (DESIGN.md,
// Voice; PATTERNS.md, Empty states): one line saying what's missing, one quiet line saying what fills it, and the one
// button that fills it. Import from your setup is a step away, in New space… itself and in ⌘P.
import { Button, CHAT_NOUN } from './controls.tsx'

export const NO_SPACE = {
  title: `No ${CHAT_NOUN.one} open`,
  hint: `A ${CHAT_NOUN.one} is a folder you work in, with its own agent and history.`,
}

type Props = { loaded: boolean; connected: boolean; newSpace: () => void }

export function NoSpaceOpen({ loaded, connected, newSpace }: Props) {
  return (
    <div className="m-auto flex max-w-420 flex-col items-center gap-16 p-24 text-center" data-no-space>
      <div className="flex flex-col gap-6">
        <strong className="text-body font-semibold text-text">{loaded ? NO_SPACE.title : connected ? 'Loading…' : 'Connecting to the core…'}</strong>
        {loaded && <p className="text-muted">{NO_SPACE.hint}</p>}
      </div>
      {loaded && (
        <Button variant="primary" disabled={!connected} onClick={newSpace}>
          New {CHAT_NOUN.one}…
        </Button>
      )}
    </div>
  )
}
