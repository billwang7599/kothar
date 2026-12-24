// Starter prompts: a few ideas of what to ask, as quiet chips in Home's empty chat. Home's are whole questions, so a
// click asks one; without an ask (a test, an extension's chat) a click puts the prompt in the box, unsent. A space's
// empty chat has none: it's the message box and one line (PATTERNS.md → Empty chats).
import { offerDraft } from '../drafts.ts'
import { wantComposerFocus } from '../composer-focus.ts'

export type Starter = { label: string; prompt: string }

/**
 * For Home, Kothar's own assistant and help: what a new user asks first, each a whole question that's sent as it's
 * clicked (Home reads the guide that ships with Kothar to answer), then an everyday ask.
 */
export const HOME_STARTERS: Starter[] = [
  { label: 'How do I use Kothar?', prompt: 'How do I use Kothar?' },
  { label: 'What are spaces?', prompt: 'What are spaces in Kothar, and when should I make one?' },
  { label: 'Plan my week', prompt: 'Help me plan my week. Ask me what’s on first.' },
]

/** Puts a starter's prompt in the chat's box and focuses it. */
export function pickStarter(chatId: string, prompt: string) {
  offerDraft(chatId, prompt)
  wantComposerFocus(chatId)
}

/**
 * A quiet round chip in an empty chat (Home's starters): a hairline pill on the page in muted text, no lift or shadow,
 * so a suggestion never reads as louder than the message box. Hover brings the text up and the accent edge; pressed
 * settles a shade darker (DESIGN.md → Empty states).
 */
export const CHIP =
  'rounded-full border px-12 py-4 text-sm text-muted transition-[color,background-color,border-color] duration-(--fast) ease-(--ease) enabled:hover:border-accent enabled:hover:text-text enabled:active:bg-hover disabled:opacity-60'

type Props = { chatId: string; starters: Starter[]; disabled?: boolean; className?: string; onPick?: (starter: Starter) => void }

export function StarterChips({ chatId, starters, disabled, className = '', onPick }: Props) {
  return (
    <ul className={`flex flex-wrap justify-center gap-6 ${className}`} aria-label="Ideas to start with">
      {starters.map((starter) => (
        <li key={starter.label}>
          <button
            type="button"
            disabled={disabled}
            data-starter
            className={CHIP}
            onClick={() => (onPick ? onPick(starter) : pickStarter(chatId, starter.prompt))}
          >
            {starter.label}
          </button>
        </li>
      ))}
    </ul>
  )
}
