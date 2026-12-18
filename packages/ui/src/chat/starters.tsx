// Starter prompts: a few ideas of what to ask, as chips in an empty chat. In a space a click puts the prompt in the
// message box, unsent, so the user can change it first. Home's are whole questions, so a click asks one.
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

/** For a space, with a folder to work in. */
export const SPACE_STARTERS: Starter[] = [
  { label: 'Tour this folder', prompt: 'Give me a quick tour of this folder: what’s in it, how it’s laid out, and where to start.' },
  { label: 'Suggest fixes', prompt: 'Look through this folder and suggest three small things worth fixing first.' },
  { label: 'Write tests', prompt: 'Find the most important code here that has no tests, and write tests for it.' },
]

/** Puts a starter's prompt in the chat's box and focuses it. */
export function pickStarter(chatId: string, prompt: string) {
  offerDraft(chatId, prompt)
  wantComposerFocus(chatId)
}

/**
 * A round chip in an empty state (a starter, Home's New space…): a lifted pill that takes the accent edge on hover and
 * settles a shade darker while pressed (DESIGN.md → Empty states).
 */
export const CHIP =
  'rounded-full border bg-elevated px-12 py-4 text-sm text-text shadow-raised transition-[background-color,border-color,box-shadow] duration-(--fast) ease-(--ease) enabled:hover:border-accent enabled:active:bg-hover enabled:active:shadow-none disabled:opacity-60'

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
