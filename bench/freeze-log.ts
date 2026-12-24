// What the freeze log (packages/core/src/freeze-log.ts) costs: starting the watch, marking a step, and a process with
// the watch on standing idle (CPU and resident memory), against the same process with it off. Run on kothar-ci:
//
//   node bench/freeze-log.ts            both, 5 rounds each, alternating; prints medians
//
// Each round is a fresh process, so the watch's module state and the worker start clean.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const IDLE_MS = 20_000
const MARKS = 1_000_000

if (process.argv[2] === 'round') {
  const on = process.argv[3] === 'on'
  const { doing, watchFreezes } = await import('../packages/core/src/freeze-log.ts')
  const dir = mkdtempSync(join(tmpdir(), 'freeze-bench-'))
  const rssBefore = process.memoryUsage.rss()
  const t0 = performance.now()
  const watch = on ? watchFreezes({ file: join(dir, 'freezes.log'), version: 'bench' }) : undefined
  const startMs = performance.now() - t0
  // Idle, with one ordinary timer as the app has: CPU used and memory held, before any step is marked.
  const keep = setInterval(() => {}, 1000)
  // The worker's own start (loading its code) is the start's cost, not idle's: both modes settle first.
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const cpu0 = process.cpuUsage()
  await new Promise((resolve) => setTimeout(resolve, IDLE_MS))
  const cpu = process.cpuUsage(cpu0)
  clearInterval(keep)
  const rss = process.memoryUsage.rss()
  // Marking a step, as turn.ts does for every engine event.
  const t1 = performance.now()
  for (let i = 0; i < MARKS; i++) doing('handling engine output', 'chat-1234abcd', 'Bash')()
  const markNs = ((performance.now() - t1) * 1e6) / MARKS
  const result = { startMs, markNs, idleCpuMsPerMin: ((cpu.user + cpu.system) / 1000) * (60_000 / IDLE_MS), rssMb: rss / 1048576, rssAddedMb: (rss - rssBefore) / 1048576 }
  await watch?.stop()
  rmSync(dir, { recursive: true, force: true })
  console.log(JSON.stringify(result))
} else {
  const rounds: Record<'off' | 'on', Record<string, number>[]> = { off: [], on: [] }
  for (let i = 0; i < 5; i++) {
    for (const mode of ['off', 'on'] as const) {
      const run = spawnSync(process.execPath, [import.meta.filename, 'round', mode], { encoding: 'utf8' })
      if (run.status !== 0) throw new Error(run.stderr)
      rounds[mode].push(JSON.parse(run.stdout.trim().split('\n').at(-1)!))
    }
  }
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!
  for (const key of Object.keys(rounds.on[0]!)) {
    const off = median(rounds.off.map((r) => r[key]!))
    const on = median(rounds.on.map((r) => r[key]!))
    console.log(`${key.padEnd(16)} off ${off.toFixed(3).padStart(9)}   on ${on.toFixed(3).padStart(9)}`)
  }
}
