/** Whether a media query matches now; false where there are none (jsdom). */
export const mediaMatches = (query: string) => typeof matchMedia === 'function' && matchMedia(query).matches
/** Whether the user asked for less motion (Reduce Motion): read when it's needed, so a change applies at once. */
export const reducedMotion = () => mediaMatches('(prefers-reduced-motion: reduce)')
