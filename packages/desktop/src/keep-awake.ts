import type { PowerSaveBlocker } from 'electron'

// The core's keep-awake hold (packages/core/src/keep-awake.ts) on Electron: 'prevent-app-suspension' keeps the Mac from
// sleeping while agents work, but lets the display sleep. The core takes it once and lets go once, so each start has
// its own stop.
export const powerSaveHold = (blocker: Pick<PowerSaveBlocker, 'start' | 'stop' | 'isStarted'>) => () => {
  const id = blocker.start('prevent-app-suspension')
  return () => {
    if (blocker.isStarted(id)) blocker.stop(id)
  }
}
