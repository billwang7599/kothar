/** Whether the user asked for less motion (Reduce Motion): read when it's needed, so a change applies at once. */
export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
