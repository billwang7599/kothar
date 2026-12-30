// A process for extension-update-process.test.ts, for what can't share the tests' own: an update that never gives the
// turn back, and how much memory many updates keep.
import { heard, liveExtensions, SAYS_BOTH } from './test-live-extensions.ts'
import { until } from './test-wait.ts'

const [mode, garage] = process.argv.slice(2) as [string, string]
const t = await liveExtensions().open(garage)
const runs = (version: string) => until(() => t.info('one')?.community?.running === version && !t.info('one')!.community!.switching, { what: `${version} to run` })
const say = (message: object) => new Promise((sent) => process.send!(message, sent))

await t.get('one', { version: '1.0.0', body: SAYS_BOTH('1.0.0') })
if (mode === 'freeze') {
  await say({ running: '1.0.0' })
  await t.update('one', { version: '1.1.0', before: 'for (;;);' })
} else {
  // The first few load what Kothar itself keeps.
  const updates = async (from: number, to: number) => {
    for (let n = from; n <= to; n++) {
      await t.update('one', { version: `1.${n}.0`, body: SAYS_BOTH(`1.${n}.0`) })
      await runs(`1.${n}.0`)
      heard().length = 0
      t.messages.length = 0
      t.replies.length = 0
    }
    globalThis.gc!()
    return process.memoryUsage().heapUsed
  }
  const before = await updates(1, 10)
  const after = await updates(11, 60)
  await say({ perUpdate: (after - before) / 50 })
  process.exit()
}
