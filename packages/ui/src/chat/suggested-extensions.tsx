// A few community extensions to start with (SUGGESTED_EXTENSIONS, shipped with Kothar), so a new user learns that the
// Marketplace exists and what lives there. Showing them reads nothing from the network. Home's first welcome names them
// in one quiet line: each opens the Marketplace on its entry, where Install asks once and turns it on. Setup says nothing
// of them: it asks only for an AI.
import { SUGGESTED_EXTENSIONS, type ExtensionInfo } from '@kothar/core/shared'
import { Hint } from '../controls.tsx'
import { showInMarketplace } from '../market-shared.tsx'
import { Text } from '../text-row.tsx'

export const SUGGESTED_LINE = 'Community extensions to try:'

/**
 * Home's first welcome: the suggestions not installed yet, as names in one quiet line, each opening the Marketplace on
 * its entry (its one-line description in a tooltip). Nothing once they're all installed.
 */
export function SuggestedLine({ extensions }: { extensions: readonly ExtensionInfo[] }) {
  const left = SUGGESTED_EXTENSIONS.filter((s) => !extensions.some((e) => e.id === s.id && e.community))
  if (!left.length) return null
  return (
    <p className="mt-24 text-sm text-pretty text-faint" data-suggested-extensions>
      {SUGGESTED_LINE}{' '}
      {left.flatMap((s, i) => [
        i > 0 && ' ',
        // Its dot stays with it, so a line that wraps never starts with one.
        <Text kind="value" key={s.id}>
          <Hint text={s.line}>
            <button
              type="button"
              className="rounded-sm text-muted transition-colors duration-(--fast) ease-(--ease) hover:text-text focus-visible:text-text"
              data-suggested={s.id}
              onClick={() => showInMarketplace('extension', s.id)}
            >
              {s.name}
            </button>
          </Hint>
          {i < left.length - 1 && <span aria-hidden="true"> ·</span>}
        </Text>,
      ])}
    </p>
  )
}
