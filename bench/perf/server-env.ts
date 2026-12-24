// The same resources for every run of the server cost check (server-cost.ts), so its numbers compare: the core on two
// fast physical cores of its own and the harness on a third, a fixed Node heap and memory limit, and nothing else busy
// on those cores while it runs. Where that can't be had, the check says "not measured"; it never measures on less.
//
// Why: kothar-ci is a container on a CPU with fast and slow cores (the same work takes ~25% more CPU time on a slow
// one), given a mix of both that the host may change, and Node sizes its heap from the memory it finds.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { cpus } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'

export const CORE_CPUS = 2
export const HARNESS_CPUS = 1
/** For the test's environment only, well above what any scenario needs; Kothar itself has no cap. A core that passes it
 *  is an error (overMemory). Not a cgroup limit: the PR check's runner is a service user, who can't make one, and with
 *  the heap's size fixed below nothing in Node looks at the limit. */
export const MEMORY_LIMIT_MB = 2048
export const HEAP_MB = 1024
/** V8's own default on a 64-bit machine, fixed so it can't follow the memory limit. */
export const SEMI_SPACE_MB = 16

/** What a result was measured on. Two results compare only when every field is the same (differences). */
export type Environment = { cpu: string; cores: string; harnessCores: string; memoryMB: number; heapMB: number; semiSpaceMB: number; node: string }

const notMeasured = (why: string) => Object.assign(new Error(why), { code: 'PERF_MACHINE_BUSY' })

/** "0,3,6-8" as numbers. */
export const cpuList = (text: string) =>
  text.trim().split(',').filter(Boolean).flatMap((part) => {
    const [from, to = from] = part.split('-').map(Number)
    return Array.from({ length: to! - from! + 1 }, (_, i) => from! + i)
  })

/** A physical core: the thread of it to use, and every thread on it (some may belong to others on the host). */
export type Core = { cpu: number; threads: number[] }

/** The fast physical cores this process may use, one thread of each. */
export function fastCores(allowed: number[], fast: number[], threadsOf: (cpu: number) => number[]): Core[] {
  const cores = new Map<string, Core>()
  for (const cpu of allowed) {
    if (!fast.includes(cpu)) continue
    const threads = threadsOf(cpu)
    if (!cores.has(threads.join())) cores.set(threads.join(), { cpu, threads })
  }
  return [...cores.values()]
}

const read = (file: string) => readFileSync(file, 'utf8')
const cpuDir = (cpu: number) => `/sys/devices/system/cpu/cpu${cpu}`

/** Time each CPU has spent idle, in ms, from the host's own counters: they cover threads outside this container too. */
const idleMs = (cpu: number) =>
  readdirSync(`${cpuDir(cpu)}/cpuidle`).filter((name) => name.startsWith('state')).reduce((sum, name) => sum + Number(read(`${cpuDir(cpu)}/cpuidle/${name}/time`)), 0) / 1000

/** How much CPU a process and the children it has waited for have used, in ms. */
export const processMs = (pid: number) => {
  const fields = read(`/proc/${pid}/stat`).split(') ')[1]!.split(' ')
  return [11, 12, 13, 14].reduce((sum, i) => sum + Number(fields[i]), 0) * 10
}

/** How much of one core, over the measured time, others may use before the numbers can't be trusted. A quiet machine's
 *  own background reads up to about 4% on each core. */
export const MAX_FOREIGN = 0.15
export const MAX_SIBLING = 0.15

/** Why cores weren't the core's alone, or undefined if they were. Pure, so it can be tested. */
export function foreignUse({ elapsedMs, ownMs, busyMs, siblingBusyMs }: { elapsedMs: number; ownMs: number; busyMs: number; siblingBusyMs: number[] }) {
  const others = (busyMs - ownMs) / elapsedMs
  if (others > MAX_FOREIGN) return `other work used ${Math.round(others * 100)}% of a core on the cores being measured`
  const sibling = Math.max(0, ...siblingBusyMs) / elapsedMs
  if (sibling > MAX_SIBLING) return `the other thread of a measured core was ${Math.round(sibling * 100)}% busy`
  return undefined
}

export type Bench = {
  environment: Environment
  coreCpus: number[]
  /** The other CPUs allowed, slow ones included, for cores whose CPU time isn't read: never beside a measured core. */
  otherCpus: number[]
  /** Watches the measured cores until the returned function is called with the CPU the watched cores used: why they weren't its alone, if so. */
  watch: () => (ownMs: number) => string | undefined
}

/** Picks the cores, and moves this process onto its own. Throws "not measured". */
export async function openBench(): Promise<Bench> {
  if (process.platform !== 'linux' || !existsSync('/sys/devices/cpu_core/cpus')) throw notMeasured('this machine has no fast and slow cores to tell apart: run on kothar-ci')
  const allowed = cpuList(/^Cpus_allowed_list:\s*(.*)$/m.exec(read('/proc/self/status'))![1]!)
  const cores = fastCores(allowed, cpuList(read('/sys/devices/cpu_core/cpus')), (cpu) => cpuList(read(`${cpuDir(cpu)}/topology/thread_siblings_list`)))
  const needed = CORE_CPUS + HARNESS_CPUS
  if (cores.length < needed) throw notMeasured(`this needs ${needed} fast physical cores and may use ${cores.length} (CPUs ${allowed.join(',')})`)
  // The quietest first, every thread of each counted, so a core whose other thread is someone else's goes last.
  const before = cores.map(({ threads }) => threads.reduce((sum, cpu) => sum + idleMs(cpu), 0))
  // real-time: how busy a core is can only be seen over a stretch of time.
  await wait(1500)
  const idle = new Map(cores.map((core, i) => [core, core.threads.reduce((sum, cpu) => sum + idleMs(cpu), 0) - before[i]!]))
  const quietest = [...cores].sort((a, b) => idle.get(b)! - idle.get(a)!)
  const own = quietest.slice(0, CORE_CPUS)
  const harness = quietest.slice(CORE_CPUS, needed)
  execFileSync('taskset', ['-a', '-c', '-p', harness.map(({ cpu }) => cpu).join(), String(process.pid)], { stdio: 'ignore' })
  const coreCpus = own.map(({ cpu }) => cpu)
  const siblings = own.flatMap(({ cpu, threads }) => threads.filter((thread) => thread !== cpu))
  return {
    environment: { cpu: cpus()[0]!.model, cores: `${CORE_CPUS} fast`, harnessCores: `${HARNESS_CPUS} fast`, memoryMB: MEMORY_LIMIT_MB, heapMB: HEAP_MB, semiSpaceMB: SEMI_SPACE_MB, node: process.version },
    coreCpus,
    otherCpus: allowed.filter((cpu) => !coreCpus.includes(cpu) && !siblings.includes(cpu) && !harness[0]!.threads.includes(cpu)),
    watch() {
      const from = { at: performance.now(), idle: new Map([...coreCpus, ...siblings].map((cpu) => [cpu, idleMs(cpu)])) }
      return (ownMs) => {
        const elapsedMs = performance.now() - from.at
        const busy = (cpu: number) => elapsedMs - (idleMs(cpu) - from.idle.get(cpu)!)
        return foreignUse({ elapsedMs, ownMs, busyMs: coreCpus.reduce((sum, cpu) => sum + busy(cpu), 0), siblingBusyMs: siblings.map(busy) })
      }
    },
  }
}

/** The command run on those CPUs only, with no CPU quota: being throttled would look like a freeze. */
export const pinned = (cpuIds: number[], command: string[]) => ['taskset', '-c', cpuIds.join(), ...command]

/** The most memory a process has had resident, in MB. */
export const peakMB = (pid: number) => Number(/^VmHWM:\s*(\d+)/m.exec(read(`/proc/${pid}/status`))?.[1] ?? 0) / 1024
export const overMemory = (peak: number) =>
  peak > MEMORY_LIMIT_MB ? `the core used ${Math.round(peak)} MB, past the ${MEMORY_LIMIT_MB} MB this check gives it (server-env.ts)` : undefined

export const HEAP_FLAGS = ['--expose-gc', `--max-old-space-size=${HEAP_MB}`, `--max-semi-space-size=${SEMI_SPACE_MB}`]

/** Which fields differ, as words; empty when results from the two compare. */
export const differences = (a: Partial<Environment>, b: Partial<Environment>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)] as (keyof Environment)[])].filter((key) => a[key] !== b[key]).map((key) => `${key} ${a[key] ?? 'unknown'} → ${b[key] ?? 'unknown'}`)

// Run by itself: what it would measure on.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bench = await openBench()
  console.log(JSON.stringify({ ...bench.environment, coreCpus: bench.coreCpus }, null, 2))
  const done = bench.watch()
  await wait(5000)
  console.log(`idle for 5 s: ${done(0) ?? 'the cores were quiet'}`)
}
