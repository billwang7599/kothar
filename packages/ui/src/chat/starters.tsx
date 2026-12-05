// Starter prompts: a few ideas of what to ask, as chips in an empty chat and on the setup screen's last step. A click
// puts the prompt in the message box, unsent, so the user can change it first.
import { offerDraft } from '../drafts.ts'
import { wantComposerFocus } from '../composer-focus.ts'

export type Starter = { label: string; prompt: string }

/** For Home, where there's no project: everyday asks. */
export const HOME_STARTERS: Starter[] = [
  { label: 'Plan my week', prompt: 'Help me plan my week. Ask me what’s on first.' },
  { label: 'Explain something', prompt: 'Explain this to me simply, with an example: ' },
  { label: 'Draft a message', prompt: 'Help me write a short, friendly message to ' },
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
            className="rounded-full border bg-bg px-12 py-4 text-sm text-text transition-[background-color,border-color] hover:border-accent disabled:opacity-60"
            onClick={() => (onPick ? onPick(starter) : pickStarter(chatId, starter.prompt))}
          >
            {starter.label}
          </button>
        </li>
      ))}
    </ul>
  )
}
