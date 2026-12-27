// How a row in an engine's list of accounts, and the form one turns into, is drawn: shared by its accounts (accounts.tsx)
// and its local model server (local-models.tsx).
import type { FormEvent, ReactNode } from 'react'
import { Button, useEscCancels } from '../controls.tsx'
import { ROW_GLIDE } from '../row-states.ts'

// A row's own box: rows touch, the list's one wash glides between them (DESIGN.md, one ink highlight per list).
export const ROW = `group/account relative flex min-w-0 items-center gap-8 rounded-md pr-6 ${ROW_GLIDE}`
export const PICK =
  'flex min-w-0 flex-1 items-center gap-8 rounded-md py-8 pl-8 text-left outline-offset-0 disabled:cursor-default'
// The ⋯ keeps its place at rest so nothing in the row moves when the pointer comes in, and takes clicks while hidden,
// as the sidebar's rows (DESIGN.md, Revealed on hover).
export const ROW_ACTION =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none opacity-0 group-hover/account:opacity-100 ' +
  'group-has-[:focus-visible]/account:opacity-100 has-data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100'

// A form's Cancel and Add wrap together, to the right on a narrow window.
const FORM_BUTTONS = 'flex shrink-0 items-center gap-8 max-[480px]:ml-auto'
// The width of a row's icon, so what's under it lines up.
export const INDENT = <span className="w-14 shrink-0" aria-hidden />
export const ADD_ROW = 'flex min-h-36 min-w-0 items-center gap-8 rounded-md py-6 pl-8 pr-6'

type AddFormProps = {
  /** Something was typed: Esc asks before dropping it. */
  dirty: boolean
  ask: string
  /** The adding or saving button's word; none hides it. */
  add?: string
  ready: boolean
  submit: () => void
  done: () => void
  children: ReactNode
  after?: ReactNode
}

/**
 * What Add account… turns into, and a local server's row while it's edited: its fields, then Cancel (or Esc), which puts
 * the row back, and Add.
 */
export function AddForm({ dirty, ask, add, ready, submit, done, children, after, ...data }: AddFormProps) {
  const ref = useEscCancels<HTMLFormElement>(done, { dirty, ask })
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    submit()
    done()
  }
  return (
    <form ref={ref} className={`${ADD_ROW} flex-wrap`} onSubmit={onSubmit} {...data}>
      {INDENT}
      {children}
      <span className={FORM_BUTTONS}>
        <Button size="small" type="button" onClick={done}>
          Cancel
        </Button>
        {add && (
          <Button size="small" variant="primary" disabled={!ready}>
            {add}
          </Button>
        )}
      </span>
      {after}
    </form>
  )
}
