// Extensions in processes of their own (docs/plans/out-of-process-extensions.md), measured: the perf suite's
// `extensions` scenario (run.ts, compared with baseline.json like the rest), and a standalone report that also shows
// the same extension behind the protocol in Kothar's process (step 2) for comparison.
//
//   node bench/perf/extension-process.ts [--runs 15] [--calls 3000]
//
// From the repo root. Measures, with no browser and no engine:
// - firstUseMs: from a tool call on a stopped extension to its answer (start the process, load main.mjs, hello, run);
// - idleProcessMB / idleOwnMB: one idle, running extension's process, resident, and what it holds alone (Linux only:
//   its anonymous pages, not Node's binary or shared libraries);
// - idleBusyMsPerS: the CPU that idle process uses, per second (it should sleep on its socket: ~0);
// - callUs / callSyncReadUs: a warm tool call that returns at once, and one that also reads from Kothar synchronously
//   (host.chat, the instant-read path);
// - leftRunning: of three extensions used once and then left alone, how many processes are still there after their idle
//   time (a short one here): must be 0, or idle extensions cost memory.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { connectionOf, inProcessExtension, rpcExtension } from '../../packages/core/src/extension-rpc.ts'
import { describeInProcess, processLaunch, runnerEntry, NODE_RUNNER } from '../../packages/core/src/extension-process.ts'
import { createLocalMachine } from '../../packages/core/src/machine.ts'

const SOURCE = `
export default {
  id: 'bench',
  name: 'Bench',
  description: 'Measures.',
  enabledByDefault: true,
  tools: [
    { name: 'bench_echo', description: 'Echo', inputSchema: { type: 'object' }, offered: () => true, run: (input) => input },
    { name: 'bench_read', description: 'Read', inputSchema: { type: 'object' }, offered: () => true, run: (input, call) => call.host.chat('a') },
  ],
}
`

const uses = ['tools', 'readChats'] as const
const wire = { id: 'bench', version: '1.0.0', api: 1 as const, uses: [...uses] }
const host = { chat: (id: string) => ({ id, name: 'A' }), error: () => {}, refresh: () => {} } as unknown as ExtensionHost
const caller = { id: 'a', name: 'A', engine: 'fake' }
const allows = (use: string) => (uses as readonly string[]).includes(use)

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const round = (x: number) => Math.round(x * 10) / 10
const tool = (extension: Extension, i: number) => (input: Record<string, unknown>) =>
  Promise.resolve(extension.tools![i]!.run(input, { caller, values: {}, host }))

// CPU time a process has used, in ms: /proc on Linux, else ps (to the hundredth of a second).
function cpuMs(pid: number): number {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')
    // utime and stime, fields 14 and 15 of stat (11 and 12 after the name), in clock ticks of 10 ms.
    return (Number(fields[11]) + Number(fields[12])) * 10
  } catch {
    const [rest, minutes = '0'] = execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(':').reverse()
    return (Number(minutes) * 60 + Number(rest)) * 1000
  }
}

const alive = (pid: number | undefined) => {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export type ExtensionMeasure = {
  firstUseMs: number
  firstUseRange: [number, number]
  idleProcessMB: number
  idleOwnMB?: number
  idleBusyMsPerS: number
  callUs: number
  callSyncReadUs: number
  leftRunning: number
  inKotharsProcess?: { callUs: number; callSyncReadUs: number }
}

export async function measureExtensionProcess({ runs = 9, calls = 2000, compare = false } = {}): Promise<ExtensionMeasure> {
  // Kothar runs extensions from the runner as plain JavaScript; when it can't make that, it falls back to the TypeScript
  // runner, which loads Node's type stripper (~28 MB and ~33 ms more each). Numbers from the fallback measure the
  // machine's /tmp, not the code, so say why instead of reporting them as a slowdown.
  if (runnerEntry() === NODE_RUNNER) throw new Error('extensions: the runner fell back to TypeScript (see "Extensions start from TypeScript" above), so its size and start time would not compare with the baseline')
  const dir = mkdtempSync(join(tmpdir(), 'kothar-xp-bench-'))
  const main = join(dir, 'main.mjs')
  writeFileSync(main, SOURCE)
  const machine = createLocalMachine()
  const base = { machine, id: 'bench', main, manifest: wire, cwd: dir, log: () => {} }
  const made: Extension[] = []
  const own = (idleMs?: number) => {
    const extension = rpcExtension({
      manifest: { id: 'bench', version: '1.0.0', uses: [...uses] },
      allows,
      described: hello.extension,
      storageDir: dir,
      launch: () => processLaunch(base),
      ...(idleMs !== undefined && { idleMs }),
    })
    made.push(extension)
    return extension
  }
  let hello: Awaited<ReturnType<typeof describeInProcess>>
  try {
    hello = await describeInProcess(base)
    const extension = own()
    const connection = connectionOf(extension)!

    // First use: stopped, then one call.
    const firsts: number[] = []
    for (let i = 0; i < runs; i++) {
      await connection.close()
      const started = performance.now()
      await tool(extension, 0)({ i })
      firsts.push(performance.now() - started)
    }

    // Idle: started fresh and used once (as a panel or a tool call leaves it), then its size and what CPU it uses over
    // 3 s of nothing. Before the per-call loops, whose garbage would make its size depend on when it last collected.
    await connection.close()
    await tool(extension, 0)({})
    await wait(500)
    const pid = connection.pid!
    const rssKb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim())
    let ownKb: number | undefined
    try {
      // Its anonymous pages (heap, stacks), which no other process can share. Not its private pages: a page of Node's
      // own binary counts as private when no other process happens to have it mapped at that moment, so on a busy
      // machine the same process read 42.7 MB "private" where it usually reads 19-20, with the same resident size.
      const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
      ownKb = Number(/^Anonymous:\s+(\d+)/m.exec(rollup)?.[1] ?? 0)
    } catch {
      // Not Linux.
    }
    const IDLE_WINDOW_MS = 3000
    const cpuBefore = cpuMs(pid)
    await wait(IDLE_WINDOW_MS)
    const idleBusyMsPerS = (cpuMs(pid) - cpuBefore) / (IDLE_WINDOW_MS / 1000)

    // Per call, warm, one after another.
    const perCall = async (run: (input: Record<string, unknown>) => Promise<unknown>) => {
      for (let i = 0; i < 200; i++) await run({ i })
      const started = performance.now()
      for (let i = 0; i < calls; i++) await run({ i })
      return ((performance.now() - started) / calls) * 1000
    }
    const callUs = await perCall(tool(extension, 0))
    const callSyncReadUs = await perCall(tool(extension, 1))

    await connection.close()

    // Three extensions used once, then left alone past a short idle time: none should still have a process.
    const IDLE_MS = 300
    const several = [own(IDLE_MS), own(IDLE_MS), own(IDLE_MS)]
    await Promise.all(several.map((one) => tool(one, 0)({})))
    const pids = several.map((one) => connectionOf(one)!.pid)
    const deadline = Date.now() + IDLE_MS + 10_000
    while (Date.now() < deadline && pids.some(alive)) await wait(50)
    const leftRunning = pids.filter(alive).length

    let inKotharsProcess: ExtensionMeasure['inKotharsProcess']
    if (compare) {
      const real: Extension = (await import(pathToFileURL(main).href)).default
      const inside = inProcessExtension(real, { ...wire, name: 'Bench', author: 'Kothar', description: '' }, { allows, storageDir: dir })
      made.push(inside)
      inKotharsProcess = { callUs: round(await perCall(tool(inside, 0))), callSyncReadUs: round(await perCall(tool(inside, 1))) }
    }

    return {
      firstUseMs: round(median(firsts)),
      firstUseRange: [round(Math.min(...firsts)), round(Math.max(...firsts))],
      idleProcessMB: round(rssKb / 1024),
      ...(ownKb !== undefined && { idleOwnMB: round(ownKb / 1024) }),
      idleBusyMsPerS: round(idleBusyMsPerS),
      callUs: round(callUs),
      callSyncReadUs: round(callSyncReadUs),
      leftRunning,
      ...(inKotharsProcess && { inKotharsProcess }),
    }
  } finally {
    await Promise.all(made.map((extension) => connectionOf(extension)?.close()))
    await machine.stopAll()
    rmSync(dir, { recursive: true, force: true })
  }
}

// The scenario's metrics for run.ts: lower is better for each.
export async function extensionsScenario(): Promise<Record<string, number>> {
  const m = await measureExtensionProcess()
  return {
    firstUseMs: m.firstUseMs,
    idleProcessMB: m.idleProcessMB,
    ...(m.idleOwnMB !== undefined && { idleOwnMB: m.idleOwnMB }),
    idleBusyMsPerS: m.idleBusyMsPerS,
    callUs: m.callUs,
    callSyncReadUs: m.callSyncReadUs,
    leftRunning: m.leftRunning,
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '15' }, calls: { type: 'string', default: '3000' } } })
  const runs = Number(values.runs)
  const result = await measureExtensionProcess({ runs, calls: Number(values.calls), compare: true })
  console.log(JSON.stringify({ machine: `${process.platform} ${process.arch}, Node ${process.versions.node}`, ...result }, null, 2))
  console.log(`
first use          ${result.firstUseMs} ms median (${result.firstUseRange[0]}–${result.firstUseRange[1]}, ${runs} runs)
idle process       ${result.idleProcessMB} MB resident${result.idleOwnMB !== undefined ? `, ${result.idleOwnMB} MB its own` : ''}, ${result.idleBusyMsPerS} ms CPU/s
per call, echo     ${result.callUs} µs own process | ${result.inKotharsProcess!.callUs} µs in Kothar's
per call, + read   ${result.callSyncReadUs} µs own process | ${result.inKotharsProcess!.callSyncReadUs} µs in Kothar's
left running       ${result.leftRunning} of 3 after their idle time`)
}
