// A process for unexpected-errors.test.ts, which tells it over IPC when to go wrong.
//
//   core          the real start (runCoreProcess, from KOTHAR_* variables), with a process running beside it as an engine's
//                 would: it writes the file named next once it's asked to end
//   stop <how>    only the last resort and the signals, with a stop that ends ('ok'), never ends ('hangs') or throws
//                 ('throws'); a signal's own stop ends at once. Then its limit in ms, if not 200
//
// Messages in: { boom: text } throws an error nobody catches, { print: n } writes n lines to both outputs. Messages out:
// { ready: true, engine? }, { printed: true }, { stopping: n } each time the stop runs.
import { closeOnSignals, runCoreProcess } from './core-process.ts'
import { localMachine } from './machine.ts'
import { stopOnUnexpectedErrors } from './unexpected-errors.ts'

const [mode, detail, limitMs] = process.argv.slice(2)

const boom = (message: string) =>
  setImmediate(() => {
    throw Object.assign(new TypeError(message), { headers: { authorization: 'Bearer field-secret' } })
  })

process.on('message', (message: { boom?: string; print?: number }) => {
  if (message.boom !== undefined) boom(message.boom)
  if (message.print) {
    let left = message.print
    const next = () => {
      console.log('out')
      console.error('err')
      if (--left) setImmediate(next)
      else process.send!({ printed: true })
    }
    next()
  }
})

if (mode === 'core') {
  await runCoreProcess()
  const engine = localMachine.spawn(
    process.execPath,
    ['-e', `process.on('SIGTERM', () => { require('node:fs').writeFileSync(${JSON.stringify(detail)}, ''); process.exit(0) }); setInterval(() => {}, 1000); console.log('up')`],
    { cwd: process.cwd() },
  )
  engine.onStdout(() => process.send!({ ready: true, engine: engine.pid }))
} else {
  // Kept open as a core's server keeps it.
  setInterval(() => {}, 1 << 30)
  closeOnSignals(async () => {})
  let stops = 0
  stopOnUnexpectedErrors({
    limitMs: Number(limitMs ?? 200),
    stop: () => {
      process.send!({ stopping: ++stops })
      // More of them while it stops.
      for (let i = 0; i < 20; i++) boom('again')
      if (detail === 'throws') throw new Error('stop broke')
      return new Promise<void>((resolve) => detail === 'ok' && setTimeout(resolve, 20))
    },
  })
  process.send!({ ready: true })
}
