// Step 4 of docs/plans/out-of-process-extensions.md, measured: an extension in a process of its own against the same
// extension behind the protocol in Kothar's process (step 2).
//
//   node bench/perf/extension-process.ts [--runs 15] [--calls 3000]
//
// From the repo root. Prints, as JSON and a table:
// - first use: from a tool call on a stopped extension to its answer (start the process, load main.mjs, hello, run);
// - memory: the resident size of one idle, running extension's process;
// - per call: a warm tool call that returns at once, and one that also reads from Kothar synchronously (host.chat),
//   each against the in-process runner.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { connectionOf, inProcessExtension, rpcExtension } from '../../packages/core/src/extension-rpc.ts'
import { describeInProcess, processLaunch } from '../../packages/core/src/extension-process.ts'
import { createLocalMachine } from '../../packages/core/src/machine.ts'

const { values } = parseArgs({ options: { runs: { type: 'string', default: '15' }, calls: { type: 'string', default: '3000' } } })
const runs = Number(values.runs)
const calls = Number(values.calls)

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

const dir = mkdtempSync(join(tmpdir(), 'kothar-xp-bench-'))
const main = join(dir, 'main.mjs')
writeFileSync(main, SOURCE)
const machine = createLocalMachine()
const uses = ['tools', 'readChats'] as const
const wire = { id: 'bench', version: '1.0.0', api: 1 as const, uses: [...uses] }
const host = { chat: (id: string) => ({ id, name: 'A' }), error: () => {}, refresh: () => {} } as unknown as ExtensionHost
const caller = { id: 'a', name: 'A', engine: 'fake' }

const base = { machine, id: 'bench', main, manifest: wire, cwd: dir, log: () => {} }
const hello = await describeInProcess(base)
const own = rpcExtension({
  manifest: { id: 'bench', version: '1.0.0', uses: [...uses] },
  allows: (use) => (uses as readonly string[]).includes(use),
  described: hello.extension,
  storageDir: dir,
  launch: () => processLaunch(base),
})
const real: Extension = (await import(pathToFileURL(main).href)).default
const inside = inProcessExtension(real, { ...wire, name: 'Bench', author: 'Kothar', description: '' }, { allows: (use) => (uses as readonly string[]).includes(use), storageDir: dir })

const tool = (extension: Extension, i: number) => (input: Record<string, unknown>) =>
  Promise.resolve(extension.tools![i]!.run(input, { caller, values: {}, host }))

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const ms = (x: number) => Math.round(x * 10) / 10

// First use: stopped, then one call.
const firsts: number[] = []
const connection = connectionOf(own)!
for (let i = 0; i < runs; i++) {
  await connection.close()
  const started = performance.now()
  await tool(own, 0)({ i })
  firsts.push(performance.now() - started)
}

// Memory: the process idle and running (its resident size, from ps: kB).
await tool(own, 0)({})
const pid = connection.pid!
const rssKb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim())
let idleKb: number | undefined
try {
  // Linux: what it holds alone (private), not counting shared libraries.
  const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
  idleKb = ['Private_Clean', 'Private_Dirty'].map((key) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(rollup)?.[1] ?? 0)).reduce((a, b) => a + b, 0)
} catch {
  // Not Linux.
}

// Per call, warm, one after another.
const perCall = async (run: (input: Record<string, unknown>) => Promise<unknown>) => {
  for (let i = 0; i < 200; i++) await run({ i })
  const started = performance.now()
  for (let i = 0; i < calls; i++) await run({ i })
  return ((performance.now() - started) / calls) * 1000
}
const result = {
  machine: `${process.platform} ${process.arch}, Node ${process.versions.node}`,
  firstUseMs: { median: ms(median(firsts)), min: ms(Math.min(...firsts)), max: ms(Math.max(...firsts)), runs },
  idleProcessMb: { resident: ms(rssKb / 1024), ...(idleKb !== undefined && { private: ms(idleKb / 1024) }) },
  perCallUs: {
    process: { echo: ms(await perCall(tool(own, 0))), withSyncRead: ms(await perCall(tool(own, 1))) },
    inKotharsProcess: { echo: ms(await perCall(tool(inside, 0))), withSyncRead: ms(await perCall(tool(inside, 1))) },
    calls,
  },
}

await connection.close()
await connectionOf(inside)!.close()
await machine.stopAll()
rmSync(dir, { recursive: true, force: true })

console.log(JSON.stringify(result, null, 2))
console.log(`
first use          ${result.firstUseMs.median} ms median (${result.firstUseMs.min}–${result.firstUseMs.max}, ${runs} runs)
idle process       ${result.idleProcessMb.resident} MB resident${result.idleProcessMb.private !== undefined ? `, ${result.idleProcessMb.private} MB its own` : ''}
per call, echo     ${result.perCallUs.process.echo} µs own process | ${result.perCallUs.inKotharsProcess.echo} µs in Kothar's
per call, + read   ${result.perCallUs.process.withSyncRead} µs own process | ${result.perCallUs.inKotharsProcess.withSyncRead} µs in Kothar's`)
