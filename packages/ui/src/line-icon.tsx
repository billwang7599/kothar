import type { ComponentProps } from 'react'

/** A 14 px line drawing in the text's colour, for a button's or row's icon: its paths, on a 16 px grid. */
export const LineIcon = (props: ComponentProps<'svg'>) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" {...props} />
)
