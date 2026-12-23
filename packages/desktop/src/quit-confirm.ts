// "Quit Kothar?" before a quit the user starts: ⌘Q (the menu's Quit, or the Dock's), ⌘W and the window's close button,
// which quit the whole app. main.ts sends each of those through before-quit and asks mayQuit() there.
//
// Quits the user didn't start from those, or already said yes to, go on without the question: they call allow() first.
// That's the update notice's Restart, Settings' Restart, a signal (Ctrl+C on `npm run desktop`), and the system logging
// out, restarting or shutting down (powerMonitor's 'shutdown', which Kothar must not hold up). allow() also closes a
// question that's open, as if answered, so a logout doesn't wait on it.

export type QuitQuestion = { message: string; detail?: string }

/** The question, with one plain line about what quitting stops when chats are working. */
export function quitQuestion(working: number): QuitQuestion {
  if (working <= 0) return { message: 'Quit Kothar?' }
  const detail = working === 1 ? 'A chat is still working. Quitting stops it.' : `${working} chats are still working. Quitting stops them.`
  return { message: 'Quit Kothar?', detail }
}

export type QuitGate = {
  /**
   * A quit reached before-quit. True: it may go on. False: hold it; the question is open (asked once, however often
   * this is called while it is), and a yes quits again through `quit`.
   */
  mayQuit(): boolean
  /**
   * The next quit goes on without asking, and an open question closes as if answered. True when that held a quit back,
   * so the caller should quit now.
   */
  allow(): boolean
}

export function quitGate(options: {
  /** How many chats are working now (anything not idle). */
  working: () => number
  /** Shows the question; true to quit. Aborting `signal` closes it, and its answer no longer counts. */
  ask: (question: QuitQuestion, signal: AbortSignal) => Promise<boolean>
  /** Quits again (app.quit), once the user said yes. */
  quit: () => void
}): QuitGate {
  let allowed = false
  let asking: AbortController | undefined

  const askNow = async (controller: AbortController) => {
    let yes: boolean
    try {
      yes = await options.ask(quitQuestion(options.working()), controller.signal)
    } catch (error) {
      // The question couldn't be shown (the window is gone): quit as Kothar did before it asked.
      console.warn('[quit]', error)
      yes = true
    }
    if (asking === controller) asking = undefined
    // allow() closed it: whoever called that quits.
    if (controller.signal.aborted) return
    if (!yes) return
    allowed = true
    options.quit()
  }

  return {
    mayQuit() {
      if (allowed) return true
      if (!asking) {
        asking = new AbortController()
        void askNow(asking)
      }
      return false
    },
    allow() {
      allowed = true
      const held = asking
      asking = undefined
      held?.abort()
      return held !== undefined
    },
  }
}
