import { describe, expect, it } from 'vitest'
import { powerSaveHold } from './keep-awake.ts'

describe('powerSaveHold', () => {
  it('lets the display sleep, and stops the blocker it started once', () => {
    const started = new Set<number>()
    const calls: string[] = []
    let next = 0
    const blocker = {
      start: (type: 'prevent-app-suspension' | 'prevent-display-sleep') => {
        calls.push(`start ${type}`)
        started.add(++next)
        return next
      },
      stop: (id: number) => {
        calls.push(`stop ${id}`)
        return started.delete(id)
      },
      isStarted: (id: number) => started.has(id),
    }
    const release = powerSaveHold(blocker)()
    release()
    release()
    expect(calls).toEqual(['start prevent-app-suspension', 'stop 1'])
  })
})
