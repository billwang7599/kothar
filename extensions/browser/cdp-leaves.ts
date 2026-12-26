// What an agent's raw DevTools calls (browser_cdp) leave in a tab that goes when nothing is attached to it any more, so
// Kothar knows when it may let go of the tab (let-go.ts): the domains it turned on (turned on again after), the settings
// it made (a phone's size, a script added to every page), and the ids it was given that only this attachment knows.

// Methods, by how their name starts, that only read the page or act on it. Any other is taken as a setting.
const LEAVES_NOTHING =
  /^(get|describe|query|request|resolve|capture|take|print|evaluate|call|compile|run|await|release|discard|collect|global|search|dispatch|insert|synthesize|navigate|reload|handle|scroll|focus|perform|push|read|close|stopLoading|createIsolatedWorld|check|resume|step)/
// What changes the page itself, which stays changed.
const CHANGES_PAGE = /^DOM\.(set|remove|move|copy|undo|redo|mark)/
// What takes a setting back, by the setting's own start.
const UNDOES: [RegExp, string[]][] = [
  [/^clear/, ['set']],
  [/^reset/, ['set']],
  [/^remove/, ['add', 'set']],
  [/^(stop|end)/, ['start']],
]
// An id in an answer that means nothing once detached (a nodeId of 0 is none).
const HANDLE = /"(?:objectId|styleSheetId|searchId|stream)":"|"nodeIds?":\[?[1-9]/

const isOff = (params: Record<string, unknown>) =>
  Object.values(params).every((value) => !value || value === 'none' || (Array.isArray(value) && !value.length))

export type CdpLeft = {
  /** A call that worked, on the tab's own session or one of its frames' (frame). True when its answer holds an id. */
  sent(method: string, params: Record<string, unknown>, answer: string, frame: boolean): boolean
  /** Whether a setting is on that attaching again wouldn't bring back. */
  readonly set: boolean
  /** What turns on again the domains it turned on, in its order. */
  readonly enabled: [string, Record<string, unknown>][]
}

export function createCdpLeft(): CdpLeft {
  const settings = new Set<string>()
  const enabled = new Map<string, Record<string, unknown>>()
  return {
    sent(method, params, answer, frame) {
      const [domain, name] = method.split('.') as [string, string]
      if (name === 'enable') {
        // Its own interception (a request is paused until it's answered), or a frame's, isn't one to turn on again.
        if (domain === 'Fetch' || frame) settings.add(method)
        else enabled.set(method, params)
      } else if (name === 'disable') {
        enabled.delete(`${domain}.enable`)
        for (const setting of [...settings]) if (setting.startsWith(`${domain}.`)) settings.delete(setting)
      } else if (method === 'Overlay.hideHighlight') {
        for (const setting of [...settings]) if (setting.startsWith('Overlay.highlight')) settings.delete(setting)
      } else if (!LEAVES_NOTHING.test(name) && !CHANGES_PAGE.test(method)) {
        const undoes = UNDOES.find(([start]) => start.test(name))
        if (undoes) for (const start of undoes[1]) settings.delete(`${domain}.${name.replace(undoes[0], start)}`)
        else if (Object.keys(params).length && isOff(params)) settings.delete(method)
        else settings.add(method)
      }
      return HANDLE.test(answer)
    },
    get set() {
      return settings.size > 0
    },
    get enabled() {
      return [...enabled]
    },
  }
}
