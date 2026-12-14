// The link preview: what Messages, Slack, X, Discord, LinkedIn and WhatsApp show when someone shares a kothar.sh link.
// The files are rendered by website/social/render.mjs (see DESIGN.md, "Link preview"); this says where they are.
// Bump VERSION whenever the files change: apps cache a preview by its address, so a new one needs a new address.
const VERSION = 3
const ORIGIN = 'https://kothar.sh'

export const PREVIEW = {
  image: `${ORIGIN}/social/preview.png?v=${VERSION}`,
  video: `${ORIGIN}/social/preview.mp4?v=${VERSION}`,
  width: 1200,
  height: 630,
  alt: 'Kothar: an engine picker that switches from Claude Code to Codex, OpenCode and any ACP agent, with every message kept.',
}

// The still's tags, for every page (the homepage's Site.astro and the Wiki's Starlight head).
export const imageTags = [
  ['property', 'og:image', PREVIEW.image],
  ['property', 'og:image:type', 'image/png'],
  ['property', 'og:image:width', String(PREVIEW.width)],
  ['property', 'og:image:height', String(PREVIEW.height)],
  ['property', 'og:image:alt', PREVIEW.alt],
  ['name', 'twitter:image', PREVIEW.image],
  ['name', 'twitter:image:alt', PREVIEW.alt],
]

// The clip's tags, on the homepage only. Messages downloads a direct MP4 here and plays it muted and looping in the
// bubble; Discord shows it as a video with the still as its poster. X, Slack, LinkedIn and WhatsApp ignore it.
export const videoTags = [
  ['property', 'og:video', PREVIEW.video],
  ['property', 'og:video:secure_url', PREVIEW.video],
  ['property', 'og:video:type', 'video/mp4'],
  ['property', 'og:video:width', String(PREVIEW.width)],
  ['property', 'og:video:height', String(PREVIEW.height)],
]
