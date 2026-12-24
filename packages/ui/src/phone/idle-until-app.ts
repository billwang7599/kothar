import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { holdIdle } from '../idle-gate.ts'

// A phone's first screen (pairing, or why it can't reach the computer) needs none of the code the window fetches ahead
// of need while idle (late.ts: Settings, the editors, syntax highlighting, with their styles and fonts), about 0.46 MB
// compressed, which a slow link would spend before the user has even typed the code. So on a phone page those
// fetches wait until the app itself is drawn (paired), and start then as they do on the computer. The desktop window
// and `npm run dev` never take this path (phone/page.ts), so their preloading is unchanged.
//
// Held from the moment this is called, which main.tsx does in the same task that made the late modules, before any
// idle callback can run. The root it returns is the one phone/start.tsx draws into; drawing `app` lets go, once.

/** A root that holds idle fetches until `app` is drawn into it. */
export function holdIdleUntilApp(root: Root, app: ReactNode, hold: () => () => void = holdIdle): Root {
  const release = hold()
  return {
    render(node) {
      root.render(node)
      if (node === app) release()
    },
    unmount() {
      release()
      root.unmount()
    },
  }
}
