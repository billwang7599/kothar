/**
 * Holds the window's idle-time work back while the startup intro moves (intro-field.ts), so a slow first launch
 * spends its spare frames on the dots and not on loading code nobody has asked for yet (late.ts's idle loads:
 * Settings, the Markdown editor, syntax highlighting). Anything the user asks for loads at once regardless: only the
 * "while idle" fetches wait. Holds are counted; each hold's release runs once.
 */
let holds = 0
let waiting: (() => void)[] = []

/** Holds idle work until the returned release is called. */
export function holdIdle(): () => void {
  holds++
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
    if (holds > 0) return
    const run = waiting
    waiting = []
    for (const work of run) work()
  }
}

/** Runs `work` now, or once nothing holds idle work back. */
export function whenIdleFree(work: () => void) {
  if (holds > 0) waiting.push(work)
  else work()
}

/** Whether anything holds idle work back: for tests. */
export const idleHeld = () => holds > 0

/** Forgets every hold and waiting job: for tests, which leave fields running between them. */
export function resetIdleGate() {
  holds = 0
  waiting = []
}
