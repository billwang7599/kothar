// Small pieces the transcript and its cards share: the working dots, a foldable row, and their text styles.
import { createContext, useContext, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Chevron, MOTION } from '../controls.tsx'
import { StepsOpen } from '../steps.ts'
import { useFold } from './folds.ts'

export const ASSISTANT = 'min-w-0 text-body leading-[1.6] wrap-break-word'

export const BODY = 'max-h-320 overflow-y-auto py-8 pr-10 text-muted'

const DOT_STAGGER_MS = 200

export function Dots({ label, className = '' }: { label: string; className?: string }) {
  return (
    <span role="img" aria-label={label} className={`flex h-[1lh] shrink-0 items-center gap-4 ${className}`}>
      {[2, 1, 0].map((lag) => (
        <span
          key={lag}
          className="size-5 rounded-full bg-current animate-blink motion-reduce:animate-none"
          style={{ animationDelay: `-${lag * DOT_STAGGER_MS}ms` }}
        />
      ))}
    </span>
  )
}

/** True inside a turn's list of steps, whose rows draw as quiet one-line rows instead of cards. */
export const InSteps = createContext(false)

// fold: the key the user's open or closed choice is kept under (folds.ts), so it outlasts the row leaving the page.
type RowProps = { summary: ReactNode; quiet?: boolean; closed?: ReactNode; fold?: string; children: ReactNode }

/** A row that unfolds its children; closed shows under the summary only while it's folded. */
export function Row({ summary, quiet, closed, fold, children }: RowProps) {
  // Follows the chat's steps setting until the user opens or closes this row.
  const opens = useContext(StepsOpen)
  const plain = useContext(InSteps) || quiet
  const [chosen, setOpen] = useFold(fold)
  const open = chosen ?? opens
  return (
    <div className={`rounded border ${plain ? 'border-transparent text-muted' : 'bg-panel shadow-raised'}`} data-quiet={plain || undefined}>
      <button
        // The Chevron's glyph sits above the middle of the row's lowercase letters: 1.5 px for Archivo, 3 px for a
        // row led by a mono name (a tool's), as IBM Plex Mono draws lower in its box. Measured from pixels.
        className={`group @container/step flex h-28 w-full items-center gap-8 rounded pr-10 pl-8 text-left transition-colors hover:bg-raised [--chevron-y:1.5px] has-[>:nth-child(2).font-mono]:[--chevron-y:3px] ${plain ? 'text-sm' : 'text-ui'}`}
        aria-expanded={open}
        data-open={open || undefined}
        onClick={() => setOpen(!open)}
      >
        <Chevron />
        {summary}
      </button>
      {!open && closed}
      <AnimatePresence initial={false}>{open && <m.div {...MOTION.collapse}>{children}</m.div>}</AnimatePresence>
    </div>
  )
}
