// Types for ci-job.mjs (one folder per job on kothar-ci, cleared when the job ends), for its tests.
type Env = Record<string, string | undefined>
export function jobsRoot(env?: Env): string
export function directChild(root: string, child: string): string
export function jobDir(name: string, env?: Env): string
export function openJob(name: string, env?: Env): string
export function stopGroup(pgid: number, graceMs?: number): Promise<boolean>
export function runJob(name: string, command: string[], options?: { env?: Env; stdio?: 'inherit' | 'ignore' | 'pipe'; graceMs?: number }): Promise<number>
export function pathsInUse(): Set<string>
export function endJob(name: string, options?: { env?: Env; graceMs?: number }): Promise<boolean>
export function newestChange(path: string): number
export function unsavedWork(dir: string): string[]
export function sweep(options?: {
  env?: Env
  dryRun?: boolean
  now?: number
  tmpRoot?: string
  used?: Set<string>
  log?: (line: string) => void
}): Promise<{ removed: string[]; kept: { path: string; why: string[] }[] }>
