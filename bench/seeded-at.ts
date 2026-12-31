/**
 * When the spaces a check seeds were made and written to: midnight two days ago, so the sidebar always lists them under
 * Last 7 days. With a fixed date they'd be folded away in Older a month later, where no check can click them.
 */
export const SEEDED_AT = new Date(Math.floor(Date.now() / 86_400_000 - 2) * 86_400_000).toISOString()
