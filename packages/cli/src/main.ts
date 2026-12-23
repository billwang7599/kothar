#!/usr/bin/env node
// The kothar command (see commands.ts). Node runs this TypeScript as is (type stripping), like the core.
import { run } from './commands.ts'

// Reads stdin until it ends, a line ends or it passes limit bytes (kothar server pair --name-stdin): never more than limit + 1 kept.
function readStdin(limit: number): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const finish = () => {
      process.stdin.off('data', onData)
      // Let go of the pipe, or an open one keeps the process alive after its answer.
      process.stdin.destroy()
      resolve(Buffer.concat(chunks).subarray(0, limit + 1).toString('utf8'))
    }
    const onData = (chunk: Buffer) => {
      chunks.push(chunk)
      size += chunk.length
      // One line is all it takes: the Mac's ssh may keep the pipe open after it.
      if (size > limit || chunk.includes(10)) finish()
    }
    process.stdin.on('data', onData)
    process.stdin.once('end', finish)
    process.stdin.once('error', reject)
  })
}

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  stdin: readStdin,
})
