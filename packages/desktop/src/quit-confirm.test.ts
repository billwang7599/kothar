import { describe, expect, it, vi } from 'vitest'
import { quitGate, quitQuestion, type QuitQuestion } from './quit-confirm.ts'

// main.ts's before-quit, cut down to what decides: after a yes, Kothar starts closing, and a further quit while closing
// is the existing "Force quit?" question.
function app(working = 0) {
  const asked: { question: QuitQuestion; signal: AbortSignal; answer: (yes: boolean) => void }[] = []
  const events: string[] = []
  let closing = false
  const gate = quitGate({
    working: () => working,
    ask: (question, signal) =>
      new Promise<boolean>((resolve) => {
        // Electron's message box answers Cancel when its signal aborts.
        signal.addEventListener('abort', () => resolve(false))
        asked.push({ question, signal, answer: resolve })
      }),
    quit: () => beforeQuit(),
  })
  const beforeQuit = () => {
    if (closing) return void events.push('force quit?')
    if (!gate.mayQuit()) return
    closing = true
    events.push('closing')
  }
  // ⌘Q, the menu's Quit, ⌘W and the close button all end up here (the window's close calls app.quit()).
  const userQuits = beforeQuit
  return { gate, asked, events, userQuits, beforeQuit, isClosing: () => closing }
}

// The ask promise settles on a later microtask; wait for it, not for time.
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

describe('quitQuestion', () => {
  it('has no detail line when nothing is working', () => {
    expect(quitQuestion(0)).toEqual({ message: 'Quit Kothar?' })
  })

  it('says how many chats are working and that quitting stops them', () => {
    expect(quitQuestion(1)).toEqual({ message: 'Quit Kothar?', detail: 'A chat is still working. Quitting stops it.' })
    expect(quitQuestion(3)).toEqual({ message: 'Quit Kothar?', detail: '3 chats are still working. Quitting stops them.' })
  })
})

describe('quitGate', () => {
  it('asks before a quit the user starts, and quits on yes', async () => {
    const kothar = app(2)
    kothar.userQuits()
    expect(kothar.events).toEqual([])
    expect(kothar.asked).toHaveLength(1)
    expect(kothar.asked[0]!.question.detail).toBe('2 chats are still working. Quitting stops them.')
    kothar.asked[0]!.answer(true)
    await settle()
    expect(kothar.events).toEqual(['closing'])
  })

  it('counts working chats when it asks, not before', () => {
    let working = 0
    const asked: QuitQuestion[] = []
    const gate = quitGate({
      working: () => working,
      ask: (question) => {
        asked.push(question)
        return new Promise(() => {})
      },
      quit: () => {},
    })
    working = 1
    gate.mayQuit()
    expect(asked).toEqual([{ message: 'Quit Kothar?', detail: 'A chat is still working. Quitting stops it.' }])
  })

  it('leaves everything as it was on Cancel, and asks again next time', async () => {
    const kothar = app()
    kothar.userQuits()
    kothar.asked[0]!.answer(false)
    await settle()
    expect(kothar.events).toEqual([])
    expect(kothar.isClosing()).toBe(false)
    kothar.userQuits()
    expect(kothar.asked).toHaveLength(2)
  })

  it('opens one question however often ⌘Q or ⌘W is pressed while it shows', async () => {
    const kothar = app()
    kothar.userQuits()
    kothar.userQuits()
    kothar.userQuits()
    expect(kothar.asked).toHaveLength(1)
    expect(kothar.events).toEqual([])
    kothar.asked[0]!.answer(true)
    await settle()
    expect(kothar.events).toEqual(['closing'])
  })

  it('goes to "Force quit?" on a quit after the yes, without asking again', async () => {
    const kothar = app(1)
    kothar.userQuits()
    kothar.asked[0]!.answer(true)
    await settle()
    kothar.userQuits()
    expect(kothar.events).toEqual(['closing', 'force quit?'])
    expect(kothar.asked).toHaveLength(1)
  })

  it("doesn't ask for the update's Restart, Settings' Restart or a signal", () => {
    const kothar = app(1)
    expect(kothar.gate.allow()).toBe(false)
    kothar.beforeQuit()
    expect(kothar.asked).toHaveLength(0)
    expect(kothar.events).toEqual(['closing'])
  })

  it('a signal while the question is open closes it and quits', async () => {
    const kothar = app()
    kothar.userQuits()
    // onSignal: allow, then app.quit().
    kothar.gate.allow()
    kothar.beforeQuit()
    expect(kothar.asked[0]!.signal.aborted).toBe(true)
    await settle()
    // The closed question doesn't quit a second time (that would be "Force quit?").
    expect(kothar.events).toEqual(['closing'])
  })

  it('the system shutting down skips the question', () => {
    const kothar = app(3)
    // powerMonitor 'shutdown' before the system's quit: nothing was held, so the system's own quit follows.
    expect(kothar.gate.allow()).toBe(false)
    kothar.beforeQuit()
    expect(kothar.asked).toHaveLength(0)
    expect(kothar.events).toEqual(['closing'])
  })

  it('the system shutting down while the question is open closes it, and says to quit', async () => {
    const kothar = app()
    kothar.userQuits()
    // powerMonitor 'shutdown': if (quit.allow()) app.quit()
    expect(kothar.gate.allow()).toBe(true)
    kothar.beforeQuit()
    expect(kothar.asked[0]!.signal.aborted).toBe(true)
    await settle()
    expect(kothar.events).toEqual(['closing'])
  })

  it('quits as before if the question cannot be shown', async () => {
    const quits: string[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gate = quitGate({ working: () => 0, ask: () => Promise.reject(new Error('window gone')), quit: () => quits.push('quit') })
    expect(gate.mayQuit()).toBe(false)
    await settle()
    expect(quits).toEqual(['quit'])
    expect(gate.mayQuit()).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})
