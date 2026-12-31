// Starter prompts: a few ideas of what to ask, as quiet chips on Home until General has a message (inbox-welcome.tsx).
// Each is a whole question, so a click asks it. A space's empty chat has none: it's the message box and one line
// (PATTERNS.md → Empty chats).

type Starter = { label: string; prompt: string }

/**
 * What a new user asks first: how Kothar works (any space's agent can read the guide that ships with it), then an
 * everyday ask.
 */
export const HOME_STARTERS: Starter[] = [
  { label: 'How do I use Kothar?', prompt: 'How do I use Kothar?' },
  { label: 'What are spaces?', prompt: 'What are spaces in Kothar, and when should I make one?' },
  { label: 'Plan my week', prompt: 'Help me plan my week. Ask me what’s on first.' },
]

/**
 * A quiet round chip (Home's starters): a hairline pill on the page in muted text, no lift or shadow,
 * so a suggestion never reads as louder than the message box. Hover brings the text up and the accent edge; pressed
 * settles a shade darker (DESIGN.md → Empty states).
 */
export const CHIP =
  'rounded-full border px-12 py-4 text-sm text-muted transition-[color,background-color,border-color] duration-(--fast) ease-(--ease) enabled:hover:border-accent enabled:hover:text-text enabled:active:bg-hover disabled:opacity-60'

type Props = { disabled?: boolean; className?: string; onPick: (starter: Starter) => void }

export function StarterChips({ disabled, className = '', onPick }: Props) {
  return (
    <ul className={`flex flex-wrap justify-center gap-6 ${className}`} aria-label="Ideas to start with">
      {HOME_STARTERS.map((starter) => (
        <li key={starter.label}>
          <button
            type="button"
            disabled={disabled}
            data-starter
            className={CHIP}
            onClick={() => onPick(starter)}
          >
            {starter.label}
          </button>
        </li>
      ))}
    </ul>
  )
}
