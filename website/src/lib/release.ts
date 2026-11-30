// Where the Download buttons point. /download is the site's one bit of server code (worker/download.ts): it redirects
// to the newest published (non-pre-release) release's Kothar-<version>-arm64.dmg, so the buttons follow every new
// release with no site rebuild and no API call at build time. It runs on Cloudflare only; `npm run dev` has no
// /download.

export const REPO = 'https://github.com/billwang7599/kothar'
export const RELEASES = `${REPO}/releases`
export const ISSUES = `${REPO}/issues/new/choose`
export const DOWNLOAD = '/download'

/** Spread on links to GitHub so they open in a new tab and leave the site open. */
export const NEW_TAB = { target: '_blank', rel: 'noopener' }

export interface Release {
  /** The newest release's DMG. */
  href: string
}

export function latestRelease(): Release {
  return { href: DOWNLOAD }
}
