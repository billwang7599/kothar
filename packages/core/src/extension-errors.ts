// Community extensions run in Kothar's own process, so an error in one's timer or event listener reaches the same last
// resort as Kothar's own (unexpected-errors.ts). This tells the two apart: an extension's is logged and shown as that
// extension's, and Kothar and its engines carry on. One bad extension must never end every agent's work.
//
// Whose it is, is read from the error's stack:
//
// - A frame in the folder of an extension that's on names it, whatever else is on the stack: a host call that refuses
//   something in an extension's timer is still that extension's error. Core extensions aren't in there: they're Kothar.
// - Only Node's frames, or none, and a code of Node's own (ECONNRESET, ENOTFOUND, a missing program or file, a bad
//   certificate): something outside failed, on a socket, child process or stream whose 'error' nobody listens to. It says
//   nothing of who opened it, but no code of ours was running when it was thrown, so nothing was cut off halfway, which
//   is the reason to stop. (True as long as Kothar never throws on an error Node hands to a callback: such an error has
//   no frame of Kothar's either.) Kothar listens for errors on its own sockets, servers, processes and streams, so it's
//   most likely an extension's.
// - Something thrown that is no error at all (throw 'text') carries no stack. Kothar only throws errors, so with an
//   extension on, it's an extension's.
//
// Anything else is Kothar's own and stops it.
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { ReplacedCopyError } from './extension-copy.ts'
import { errorForLog } from './unexpected-errors.ts'

/** How long an extension's errors stay unreported after one that was: a timer can fail every few milliseconds, all night. */
export const QUIET_MS = 10 * 60_000

type Installed = { id: string; name: string; dir: string }
type Watched = { id: string; name: string; starts: string[] }

export type ExtensionErrors = ReturnType<typeof openExtensionErrors>

export function openExtensionErrors({
  secrets = () => [],
  log = (line) => console.error(line),
  // Never set back, as the clock can be.
  now = () => performance.now(),
}: {
  /** Strings that must never reach the log, such as the window's token. */
  secrets?: () => string[]
  log?: (line: string) => void
  now?: () => number
} = {}) {
  // Kept through a restart in place (npm run dev): an old run's timers may still fire.
  const watched = new Map<string, Watched>()
  const reported = new Map<string, { at: number; leftOut: number }>()
  let show: (id: string, error: unknown) => void = () => {}

  const ownerOf = (places: string[]) => {
    for (const place of places) {
      for (const extension of watched.values()) if (extension.starts.some((start) => isIn(place, start))) return extension
    }
    return undefined
  }

  // At most one per QUIET_MS for each extension, and for all those that name none ('').
  const report = (id: string, what: string, error: unknown) => {
    const last = reported.get(id)
    if (last && now() - last.at < QUIET_MS) return void last.leftOut++
    reported.set(id, { at: now(), leftOut: 0 })
    const more = last?.leftOut ? ` (and ${last.leftOut} more since the last one here)` : ''
    // Each on its own: a log that fails is no reason not to tell the user.
    quietly(() => log(`Kothar: ${what}, and Kothar carries on${more}: ${errorForLog(error, secrets())}`))
    if (id) quietly(() => show(id, error))
  }

  return {
    /** The extensions whose code may run in this process. Told before any is imported: importing one can start its timers. */
    watch(installed: Installed[]) {
      for (const { id, name, dir } of installed) watched.set(id, { id, name, starts: startsOf(dir) })
    },
    /** How the user is told: by the core, once it's open. Until then an error is only logged. */
    showWith(showError: (id: string, error: unknown) => void) {
      show = showError
    },
    /** Whether Kothar can carry on after this error, which nothing caught; if so, it's reported here. Never throws. */
    carriesOn(error: unknown): boolean {
      try {
        // A timer an old copy left behind: refused, and logged there.
        if (error instanceof ReplacedCopyError) return true
        const places = placesOf(error)
        const extension = ownerOf(places)
        if (extension) report(extension.id, `the extension ${extension.name} failed`, error)
        else if (isNodes(error, places) || (watched.size > 0 && !(error instanceof Error) && !places.length)) {
          report('', 'an error nobody listened for, likely an extension\'s', error)
        } else return false
        return true
      } catch {
        // An error that can't even be read, such as one whose stack throws.
        return false
      }
    },
  }
}

function quietly(run: () => void) {
  try {
    run()
  } catch {}
}

/** How a frame in this folder starts: as an import's URL (encoded) or a require's path, and as the folder a link leads to. */
function startsOf(dir: string): string[] {
  const dirs = [dir]
  // Gone by now: only the path it had.
  quietly(() => dirs.push(realpathSync(dir)))
  return [...new Set(dirs)].flatMap((path) => [`${pathToFileURL(path).href}/`, `${path}/`])
}

/** Where each frame of an error's stack is, without its "at". The message is left out: it can quote another stack. */
function placesOf(error: unknown): string[] {
  const { stack, message } = (error ?? {}) as { stack?: unknown; message?: unknown }
  if (typeof stack !== 'string') return []
  const at = typeof message === 'string' ? stack.indexOf(message) : -1
  const frames = at < 0 ? stack : stack.slice(at + (message as string).length)
  return frames.split('\n').flatMap((line) => /^\s+at (?:async )?(.+)$/.exec(line)?.[1] ?? [])
}

// "file:///…:1:2" or "name (file:///…:1:2)".
const isIn = (place: string, start: string) => place.startsWith(start) || place.includes(` (${start}`)

const isNodes = (error: unknown, places: string[]) =>
  error instanceof Error &&
  typeof (error as NodeJS.ErrnoException).code === 'string' &&
  places.every((place) => isIn(place, 'node:') || place.endsWith('(<anonymous>)'))
