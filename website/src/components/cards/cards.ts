// The homepage's engine cards: one short clip each of a chat in the app on a demo project, recorded with
// site-media/tools/flows/engine-card-*.mjs. The poster is the clip's final frame.
import ccClip from '../../assets/cards/cc.mp4?url'
import ccPoster from '../../assets/cards/cc.webp?url'
import cxClip from '../../assets/cards/cx.mp4?url'
import cxPoster from '../../assets/cards/cx.webp?url'
import ocClip from '../../assets/cards/oc.mp4?url'
import ocPoster from '../../assets/cards/oc.webp?url'
import piClip from '../../assets/cards/pi.mp4?url'
import piPoster from '../../assets/cards/pi.webp?url'
import acpClip from '../../assets/cards/acp.mp4?url'
import acpPoster from '../../assets/cards/acp.webp?url'

export interface Card {
  tag: string
  engine: string
  clip: string
  poster: string
  /** What the clip shows, for screen readers. */
  label: string
}

/** The clips' size in px: 352 × 224 CSS px of the app at 2x. */
export const CLIP = { width: 704, height: 448 }

export const cards: Card[] = [
  {
    tag: 'CC',
    engine: 'Claude Code',
    clip: ccClip,
    poster: ccPoster,
    label: 'Claude Code is asked “Pay charges twice on a double click.”, runs Grep, Edit and Bash, and replies that a double click now charges once and 4 tests pass.',
  },
  {
    tag: 'CX',
    engine: 'Codex',
    clip: cxClip,
    poster: cxPoster,
    label: 'Codex is asked “Receipts show UTC times.”, reads and edits the receipt formatter, runs the tests, and replies that it now uses the store’s timezone and 12 tests pass.',
  },
  {
    tag: 'OC',
    engine: 'OpenCode',
    clip: ocClip,
    poster: ocPoster,
    label: 'OpenCode is asked to document the new idempotency key, reads the checkout code, edits docs/checkout.md, and replies with what it added.',
  },
  {
    tag: 'PI',
    engine: 'pi',
    clip: piClip,
    poster: piPoster,
    label: 'pi is asked to add a regression test for the double charge, writes the test, runs it, and replies that all 6 checkout tests pass.',
  },
  {
    tag: 'ACP',
    engine: 'Any ACP agent',
    clip: acpClip,
    poster: acpPoster,
    label: 'Gemini CLI, an ACP agent, is asked to rename API_URL to PAYMENTS_URL, searches and edits 4 files, and leaves .env, outside its folder, for the user.',
  },
]
