// The Home Screen step a phone sees before pairing (phone/start.tsx); the same offer later, quietly, is Settings →
// Paired devices (settings/add-later.tsx). Loaded only on a phone page. What each phone can do is in phone/install.ts.
//
// - iPhone, iPad: Apple's own steps (support.apple.com/guide/iphone/iph42ab2f3a7: "Tap the More button, then tap Share.
//   If your Tabs layout is Bottom or Top, tap the Share button instead", then "Scroll down the list of options, then tap
//   Add to Home Screen", and Edit Actions when it isn't listed), worded so they're right in Chrome, Edge and Firefox
//   too, whose share sheets have the same action.
// - Android: Install Kothar opens the browser's own install when it has offered one; until then (or never, in Firefox)
//   the menu steps.
// - Always Continue in browser, never a dead button or a spinner waiting on the browser.
import { Button } from '../controls.tsx'
import { install, isApple, useInstall, type Platform } from './install.ts'

const BIG_BUTTON = 'h-44 w-full justify-center text-title'

const ICON = { width: 18, height: 18, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

/** iOS's Share glyph: a box with an arrow up out of it. */
const ShareIcon = () => (
  <svg {...ICON} aria-hidden data-icon="share">
    <path d="M10 2.5v10M6.5 6 10 2.5 13.5 6M7 8.5H5.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1H13" />
  </svg>
)

/** iOS's Add to Home Screen glyph: a plus in a rounded square. */
const AddIcon = () => (
  <svg {...ICON} aria-hidden data-icon="add">
    <rect x="3" y="3" width="14" height="14" rx="3.5" />
    <path d="M10 7v6M7 10h6" />
  </svg>
)

/** An icon as the phone's own button shows it, beside the step that names it: no edge, so it isn't taken for a button. */
const Glyph = ({ children }: { children: React.ReactNode }) => (
  <span className="inline-flex size-28 shrink-0 items-center justify-center text-accent">{children}</span>
)

function Step({ n, children, glyph }: { n: number; children: React.ReactNode; glyph?: React.ReactNode }) {
  return (
    <li className="flex min-h-44 items-center gap-12">
      <span className="flex size-24 shrink-0 items-center justify-center rounded-full bg-wash font-mono text-sm tabular-nums" aria-hidden>
        {n}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2 wrap-break-word">{children}</span>
      {glyph && <Glyph>{glyph}</Glyph>}
    </li>
  )
}

/** Where the Share button hides when it isn't in sight: Firefox's menu is ☰, the others' (Safari's included) ⋯. */
const menuFirst = (p: Platform) => (/FxiOS/.test(p.userAgent) ? 'Don’t see it? Open the menu first.' : 'Don’t see it? Tap ⋯ first.')

function AppleSteps({ platform }: { platform: Platform }) {
  return (
    <ol className="flex flex-col gap-4 text-body" aria-label="Steps" data-home-steps="apple">
      <Step n={1} glyph={<ShareIcon />}>
        <span>Tap Share.</span>
        <span className="text-sm text-muted">{menuFirst(platform)}</span>
      </Step>
      <Step n={2} glyph={<AddIcon />}>
        <span>Scroll down, tap Add to Home Screen.</span>
        <span className="text-sm text-muted">Not there? Tap Edit Actions at the end.</span>
      </Step>
      <Step n={3}>Tap Add, then open Kothar from your Home Screen.</Step>
      <Step n={4}>Enter the code from your computer there.</Step>
    </ol>
  )
}

function AndroidSteps() {
  return (
    <ol className="flex flex-col gap-4 text-body" aria-label="Steps" data-home-steps="android">
      <Step n={1} glyph={<span className="text-title leading-none">⋮</span>}>
        Open your browser’s menu.
      </Step>
      <Step n={2}>Tap Add to Home screen or Install app.</Step>
    </ol>
  )
}

/** The choice before pairing: the Home Screen, or on in the browser. */
export function HomeScreenStep({ platform, onward }: { platform: Platform; onward: () => void }) {
  const state = useInstall()
  const apple = isApple(platform)
  const device = /iPad|Macintosh/.test(platform.userAgent) ? 'iPad' : 'iPhone'
  return (
    <>
      {apple ? (
        <>
          <AppleSteps platform={platform} />
          <p className="text-sm text-muted">Your {device} keeps Home Screen apps apart from the browser, so pair there, once.</p>
        </>
      ) : state === 'installed' ? (
        <p className="text-body text-muted" role="status" data-home-installed>
          Added. Open Kothar from your Home Screen, or continue here.
        </p>
      ) : state === 'offer' ? (
        <>
          <p className="text-body text-muted">It opens full screen, like an app.</p>
          <Button variant="primary" className={BIG_BUTTON} onClick={() => void install()} data-home-install>
            Install Kothar
          </Button>
        </>
      ) : (
        <AndroidSteps />
      )}
      <Button className={BIG_BUTTON} onClick={onward} data-pair-in-browser>
        Continue in browser
      </Button>
    </>
  )
}
