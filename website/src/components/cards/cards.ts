// The homepage's engine cards: one short clip each of a chat in the app on a demo project, each a different moment,
// recorded with site-media/tools/flows/engine-card-*.mjs. The poster is the clip's final frame.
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
    label: 'Claude Code is asked to push the double-charge fix and open a PR. It stops at an approval card for git push, the user clicks Approve, and it replies that it pushed fix/double-charge and opened PR #214.',
  },
  {
    tag: 'CX',
    engine: 'Codex',
    clip: cxClip,
    poster: cxPoster,
    label: 'Codex is asked “Receipts show UTC times.”, reads the receipt formatter and says it will switch to the browser’s timezone. While that plan is on screen the user sends “Use the store’s timezone, not the browser’s.”, it lands mid-turn, and Codex uses each store’s timezone instead.',
  },
  {
    tag: 'OC',
    engine: 'OpenCode',
    clip: ocClip,
    poster: ocPoster,
    label: 'OpenCode is asked to document the new idempotency key, reads the checkout code, edits docs/checkout.md, and replies with the three points the new Idempotency section makes.',
  },
  {
    tag: 'PI',
    engine: 'pi',
    clip: piClip,
    poster: piPoster,
    label: 'pi is asked to add a test for the double charge. While it works, the user queues “Then add it to the changelog.”, which waits above the message box until the turn ends; pi replies that the test passes, then the queued message is sent and pi adds the line to CHANGELOG.md.',
  },
  {
    tag: 'ACP',
    engine: 'Any ACP agent',
    clip: acpClip,
    poster: acpPoster,
    label: 'Gemini CLI, an ACP agent, is asked to rename API_URL to PAYMENTS_URL. It edits 4 files; its edit to deploy/.env, outside the space, is refused by the sandbox, and it says to change that one by hand.',
  },
]
