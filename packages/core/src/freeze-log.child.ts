// A process for freeze-log.test.ts: it starts the freeze watch on the log file it's given, then does what the test
// writes on its stdin, one command a line, and says what it did on stdout. Its main thread really blocks, so the
// worker thread is tested as it runs in the app.
//
//   ticks <n>          wait until the watch has looked n more times, then print "ticked"
//   command <secret>   mark checking a command whose text is <secret>, as turn-asks.ts does, and block for ever in a regex
//   block <file>       mark saving a chat and block until <file> exists, then print "unblocked"
//   windows <n>        post n window freezes, then a crash with the reason "last", to fill the log
//   cpu <n>            stand idle for n of the watch's looks, then print the process's CPU time and the time passed
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { doing, doingEvent, watchFreezes, watchTicks } from './freeze-log.ts'

const [file, thresholdMs, maxBytes, version] = process.argv.slice(2)
const watch = watchFreezes({
  file: file!,
  version: version!,
  thresholdMs: Number(thresholdMs),
  tickMs: 50,
  maxBytes: Number(maxBytes),
})
// The test's own handle on the process stays open while it runs.
const keepAlive = setInterval(() => {}, 1 << 30)

const afterTicks = (n: number, then: () => void) => {
  const target = watchTicks() + n
  const check = setInterval(() => {
    if (watchTicks() < target) return
    clearInterval(check)
    then()
  }, 25)
}

// A check whose regex backtracks for ever on its input, as the command check did in December.
function checkTheCommand(text: string) {
  return /^(\w+\s?)*$/.test(`${text.replace(/\W/g, 'a')}${'a'.repeat(40)}!`)
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  // The rest of the line is the argument, spaces and all (a whole command).
  const space = line.indexOf(' ')
  const what = space < 0 ? line : line.slice(0, space)
  const arg = space < 0 ? '' : line.slice(space + 1)
  if (what === 'ticks') afterTicks(Number(arg), () => console.log('ticked'))
  else if (what === 'cpu') {
    const cpu = process.cpuUsage()
    const start = performance.now()
    afterTicks(Number(arg), () => {
      const used = process.cpuUsage(cpu)
      console.log(`cpu ${(used.user + used.system) / 1000} ${performance.now() - start}`)
    })
  } else if (what === 'command') {
    const event = { type: 'permission.requested', requestId: 'r1', name: 'Bash', kind: 'shell', summary: arg, command: arg, input: { command: arg } }
    doingEvent('checking a command', 'chat-7f3a', event)
    console.log('blocking')
    checkTheCommand(arg)
  } else if (what === 'block') {
    const done = doing('saving a chat', 'chat-b10c')
    console.log('blocking')
    while (!existsSync(arg)) {
      // Busy: the main thread never gets back to its event loop.
    }
    done()
    console.log('unblocked')
  } else if (what === 'windows') {
    for (let i = 0; i < Number(arg); i++) watch.window({ type: 'unresponsive' })
    watch.window({ type: 'gone', reason: 'last', exitCode: 1 })
  } else if (what === 'exit') {
    clearInterval(keepAlive)
    void watch.stop().then(() => process.exit(0))
  }
})
afterTicks(2, () => console.log('ready'))
