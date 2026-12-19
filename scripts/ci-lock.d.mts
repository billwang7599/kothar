// Types for ci-lock.mjs (kothar-ci's browser lock), for the TypeScript that imports it (bench/perf/run.ts, tests).
export const BUSY_CODE: 'PERF_MACHINE_BUSY'
export type Lock = { release: () => Promise<void>; held: boolean }
export type LockOptions = {
  env?: Record<string, string | undefined>
  now?: () => number
  log?: (line: string) => void
  available?: boolean
  lockFiles?: (dir: string) => { gate: string; run: string }
  spawn?: (cmd: string, args: string[], options: object) => any
}
export function lockAvailable(env?: Record<string, string | undefined>): boolean
export function lockFiles(dir: string): { gate: string; run: string }
export function holdFlock(file: string, mode: 'shared' | 'exclusive', deadline: number, deps?: { spawn?: LockOptions['spawn']; now?: () => number }): Promise<(() => Promise<void>) | null>
export function takeLock(kind: 'perf' | 'browser', options?: LockOptions): Promise<Lock>
export function browserLock(): Promise<Lock>
