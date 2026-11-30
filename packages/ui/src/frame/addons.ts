/**
 * Libraries a React artifact may import beyond React, each built into a script of Kothar's own (/frame/<file>.js) that
 * the React runtime loads only when the component imports it. The frame's policy allows these URLs alongside React's.
 */
export const FRAME_ADDONS = { recharts: 'recharts', 'lucide-react': 'lucide' } as const
export type FrameAddon = keyof typeof FRAME_ADDONS

/** Hands an add-on's module to the React runtime, which loaded its script and resolves imports of it. */
export function defineAddon(name: FrameAddon, module: unknown) {
  ;(globalThis as unknown as { __kothar: { define(name: string, module: unknown): void } }).__kothar.define(name, module)
}

/** The add-ons a compiled module requires, each once, leaving out those already loaded. */
export function addonsIn(code: string, loaded: (name: string) => boolean = () => false): FrameAddon[] {
  const names = [...code.matchAll(/\brequire\((['"])([^'"]+)\1\)/g)].map((m) => m[2]!)
  return [...new Set(names)].filter((name): name is FrameAddon => Object.hasOwn(FRAME_ADDONS, name) && !loaded(name))
}
