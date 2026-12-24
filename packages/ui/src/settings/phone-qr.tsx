// The QR code a phone scans in Settings → Paired devices, loaded only when one shows. Dark squares on white in either
// scheme, since cameras read that best, drawn as one SVG path with the standard quiet border of four modules.
import { encodeQr } from './qr.ts'

/** The SVG path of a code's dark squares, one unit each, inside a border of `border` units. */
export function qrPath(text: string, border = 4) {
  const { dark, size } = encodeQr(text)
  let path = ''
  dark.forEach((row, y) => row.forEach((on, x) => on && (path += `M${x + border} ${y + border}h1v1h-1z`)))
  return { path, size: size + border * 2 }
}

export default function QrCode({ text, label }: { text: string; label: string }) {
  const { path, size } = qrPath(text)
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      width={176}
      height={176}
      className="shrink-0"
      shapeRendering="crispEdges"
      data-phone-qr
    >
      <rect width={size} height={size} rx={2} fill="#fff" />
      <path d={path} fill="#0e1016" />
    </svg>
  )
}
