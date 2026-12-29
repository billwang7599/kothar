// What Kothar tells the user about an extension's extra download (Extension.setup) without being asked: the question
// once they turn it on, and its card in the Inbox while something is still missing or, after a failure, out of date.
// The card is made only from a check that finished, so nothing shows while one runs. What has to outlive a restart (Not
// now, what was seen, turned on but not loaded yet) is in settings.json, one record per extension; the rest is kept
// here. extension-settings.ts runs the checks and installs, tells this what came of them, and sends the window what
// noticeOf says.
import type { Settings } from './settings-type.ts'
import type { SavedSetupNotice, SetupNotice } from './shared.ts'

type Why = SetupNotice['why']

const SHORT_CHARS = 160
/** An extension's own few words about its download, as one line; '' for none. */
export const shortWords = (words: unknown) => (typeof words === 'string' ? words.replace(/\s+/g, ' ').trim().slice(0, SHORT_CHARS) : '')

/** Why a download failed, for the user: Node's own words for a lost connection or a full disk say nothing to them. */
export function failureWords(error: string) {
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ENETUNREACH/i.test(error)) return "Couldn't reach the download. Check this computer's connection and try again."
  if (/ENOSPC|no space left/i.test(error)) return "There isn't enough room on this computer's disk."
  return error.trim() || "The download didn't finish."
}

// What was downloaded this recently isn't out of date: a failure right after an update has another cause, and offering
// the same update again would send the user round in circles.
const FRESH_MS = 24 * 3_600_000

export function openSetupNotices({ settings, saveSettings, now }: { settings: Settings; saveSettings: () => void; now: () => Date }) {
  // What each extension's last finished check found it lacks, and whether its last download failed.
  const lacks = new Map<string, Why>()
  const failed = new Set<string>()
  const checking = new Set<string>()
  // Turned on and found missing, until every other one just turned on is checked too.
  let toAsk: string[] = []
  // The one the window asks about.
  let asking: string | undefined

  const saved = (id: string): SavedSetupNotice => settings.setupNotices?.[id] ?? {}
  // Saves only a real change: checks run at every start, and most change nothing. A save that fails (a full disk) stops
  // no check or download: this run goes on with what's in memory. answer: the user's own, so they hear it wasn't saved.
  const save = (id: string, change: Partial<Record<keyof SavedSetupNotice, unknown>>, answer = false) => {
    const was = saved(id)
    const kept = Object.entries({ ...was, ...change }).filter(([, value]) => value !== undefined)
    const same = kept.length === Object.keys(was).length && kept.every(([key, value]) => was[key as keyof SavedSetupNotice] === value)
    if (same) return
    const { [id]: _was, ...others } = settings.setupNotices ?? {}
    const all = kept.length ? { ...others, [id]: Object.fromEntries(kept) as SavedSetupNotice } : others
    if (Object.keys(all).length) settings.setupNotices = all
    else delete settings.setupNotices
    try {
      saveSettings()
    } catch (error) {
      if (answer) throw error
      console.error("Kothar couldn't save what an extension still needs:", error)
    }
  }

  // Asks once every extension just turned on is checked: about the one that lacks something, or, with several (setup,
  // an import), none, as the Inbox lists them. Gives the ids whose question came or went.
  const settle = (): string[] => {
    const waiting = [...checking].some((id) => saved(id).turnedOn)
    if (waiting || !toAsk.length) return []
    const was = asking
    asking = toAsk.length === 1 ? toAsk[0] : undefined
    const changed = [was, ...toAsk].filter((id) => id !== undefined)
    toAsk = []
    return changed
  }
  const drop = (id: string) => {
    checking.delete(id)
    toAsk = toAsk.filter((other) => other !== id)
    if (asking === id) asking = undefined
  }

  return {
    /** The user turned it on: asked about afresh, whatever they said before. */
    turnedOn(id: string) {
      drop(id)
      lacks.delete(id)
      failed.delete(id)
      save(id, { turnedOn: true, notNow: undefined, seen: undefined, needed: undefined })
    },
    /** It stopped running: no question and no card. Gives the extensions whose question or card came or went. */
    stopped(id: string): string[] {
      const shown = lacks.has(id)
      drop(id)
      lacks.delete(id)
      failed.delete(id)
      return [...(shown ? [id] : []), ...settle()]
    },
    checkStarted: (id: string) => void checking.add(id),
    /**
     * A check finished. needed: an agent needed the download just before it, and what for. downloadFailed: the check
     * follows a download or update that failed; fresh, one that ended well. Gives the other extensions whose question
     * came or went.
     */
    checked(id: string, ready: boolean, { needed, downloadFailed = false, fresh = false }: { needed?: string; downloadFailed?: boolean; fresh?: boolean } = {}): string[] {
      const { turnedOn, seen, notNow, outdated } = saved(id)
      checking.delete(id)
      if (downloadFailed) failed.add(id)
      else failed.delete(id)
      if (ready) {
        drop(id)
        const stale = outdated !== undefined && !fresh
        if (stale) lacks.set(id, 'outdated')
        else lacks.delete(id)
        save(id, {
          turnedOn: undefined,
          needed: undefined,
          notNow: stale && notNow === 'outdated' ? notNow : undefined,
          seen: stale && seen === 'outdated' && !downloadFailed ? seen : undefined,
          ...(fresh && { outdated: undefined, freshAt: now().toISOString() }),
        })
      } else {
        lacks.set(id, 'missing')
        if (turnedOn) toAsk.push(id)
        save(id, {
          turnedOn: undefined,
          outdated: undefined,
          ...(needed !== undefined && { needed, notNow: undefined }),
          // They asked for this download, so its failing is news.
          ...(downloadFailed && seen && { seen: undefined }),
        })
      }
      return settle().filter((other) => other !== id)
    },
    /**
     * What it downloaded failed at what it's for, and may be out of date (host.setupNeeded). True if that's news: not
     * while something is missing, right after a download, or while its card says so.
     */
    outdated(id: string, problem: { what?: string; needed: string }): boolean {
      const { freshAt, notNow, outdated } = saved(id)
      const age = freshAt === undefined ? Infinity : now().getTime() - Date.parse(freshAt)
      if (lacks.get(id) === 'missing' || (age >= 0 && age < FRESH_MS) || (outdated && notNow !== 'outdated')) return false
      save(id, { outdated: problem, ...(notNow === 'outdated' && { notNow: undefined }) })
      // A check still running says so as it ends.
      if (checking.has(id)) return false
      lacks.set(id, 'outdated')
      return true
    },
    /** Why it has something to download, whatever the user said to that. */
    whyOf: (id: string) => lacks.get(id),
    /** The user started the download. */
    downloading(id: string) {
      drop(id)
      failed.delete(id)
      save(id, { turnedOn: undefined, notNow: undefined, seen: lacks.get(id) ?? 'missing' })
    },
    /** The user said Not now. */
    notNow(id: string) {
      const why = lacks.get(id)
      if (!why) return
      drop(id)
      save(id, { notNow: why, seen: why, needed: undefined }, true)
    },
    /** The Inbox showed its card. True if that's news. */
    see(id: string): boolean {
      const why = lacks.get(id)
      if (!why || (saved(id).seen === why && asking !== id)) return false
      drop(id)
      save(id, { seen: why })
      return true
    },
    /** Whether its card already says an agent needed it, so hearing it again changes nothing. */
    saysNeeded: (id: string) => lacks.get(id) === 'missing' && !saved(id).notNow && saved(id).needed !== undefined,
    /** Its card, or undefined for none. summary: the extension's few words for what it needs. */
    noticeOf(id: string, summary?: string): SetupNotice | undefined {
      const why = lacks.get(id)
      const { notNow, seen, outdated, ...missing } = saved(id)
      if (!why || notNow === why) return undefined
      const stale = why === 'outdated'
      const { needed } = stale ? outdated! : missing
      const line = failed.has(id)
        ? `The ${stale ? 'update' : 'download'} didn't finish`
        : stale
          ? `${outdated!.what ?? 'What it downloaded'} may be out of date`
          : `Needs ${summary || 'an extra download'}`
      return {
        why,
        line,
        ...(needed !== undefined && { needed: needed || (stale ? 'It failed for an agent.' : 'An agent needed it.') }),
        ...(failed.has(id) && { failed: true as const }),
        ...(seen !== why && asking !== id && { unseen: true as const }),
        ...(asking === id && { ask: true as const }),
      }
    },
  }
}
