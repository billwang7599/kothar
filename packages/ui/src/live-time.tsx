import { useMemo, type HTMLAttributes } from 'react'
import { elapsed, tickText } from './elapsed.ts'

type LiveTimeProps = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & {
  // When it started, in ms.
  since: number
  // How the time since reads; a module-level function, so the node isn't hooked up again on every render.
  words?: (ms: number) => string
}

/**
 * A time that ticks in place ("12s", "waiting 4m") without redrawing anything around it (tickText): the row that
 * shows it renders once, and the clock writes its text. Tabular figures, so it doesn't jitter as it counts.
 */
export function LiveTime({ since, words = elapsed, className = '', ...props }: LiveTimeProps) {
  const ref = useMemo(() => tickText(since, words), [since, words])
  return <span ref={ref} className={`tabular-nums ${className}`} {...props} />
}
