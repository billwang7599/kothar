// The QR code a phone scans in Settings → Phone access, loaded only when one shows (with uqr, a small MIT encoder, in
// its own chunk). Dark squares on white in either scheme, since cameras read that best, drawn as one SVG path.
import { encode } from 'uqr'

/** The SVG path of a code's dark squares, one unit each, inside a border of `border` units. */
export function qrPath(text: string, border = 2) {
  const { data, size } = encode(text, { ecc: 'M', border })
  let path = ''
  data.forEach((row, y) => row.forEach((dark, x) => dark && (path += `M${x} ${y}h1v1h-1z`)))
  return { path, size }
}

export default function QrCode({ text, label }: { text: string; label: string }) {
  const { path, size } = qrPath(text)
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className="size-[176px] shrink-0 rounded-lg bg-white"
      shapeRendering="crispEdges"
      data-phone-qr
    >
      <path d={path} fill="#0e1016" />
    </svg>
  )
}
