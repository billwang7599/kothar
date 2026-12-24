// The two Lucide icons the window draws at launch (Settings' ⓘ, the composer's account button), as plain SVG: the same
// element Lucide's components render, without loading Lucide's runtime at launch. Elsewhere lucide-react stays, in the
// parts that load when they're opened.
import type { ReactNode } from 'react'

type LineIconProps = { size: number; strokeWidth: number }

function LineIcon({ name, size, strokeWidth, children }: LineIconProps & { name: string; children: ReactNode }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`lucide lucide-${name}`}
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/** Lucide's `info`. */
export const InfoIcon = (props: LineIconProps) => (
  <LineIcon name="info" {...props}>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4" />
    <path d="M12 8h.01" />
  </LineIcon>
)

/** Lucide's `circle-user-round`. */
export const CircleUserRoundIcon = (props: LineIconProps) => (
  <LineIcon name="circle-user-round lucide-user-circle-2" {...props}>
    <path d="M17.925 20.056a6 6 0 0 0-11.851.001" />
    <circle cx="12" cy="11" r="4" />
    <circle cx="12" cy="12" r="10" />
  </LineIcon>
)
