// Reads a podcast's lines aloud with Kokoro, in a process of its own so the core never waits on the model. Kothar
// copies this file into the folder it installed kokoro-js in, so `kokoro-js` resolves from there, and runs it with
// Node (Electron's own, as Node, in the app). argv[2]: a job file, { cacheDir, model, dtype, lines: [{ text, voice,
// out }] }. It prints one JSON line per step: { type: 'download', progress } while the model downloads, { type:
// 'ready' }, { type: 'line', index } as each line's WAV is written, then { type: 'done' }; an error ends it with code 1.
import { readFileSync } from 'node:fs'

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

try {
  const job = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  const { env } = await import('@huggingface/transformers')
  env.cacheDir = job.cacheDir
  const { KokoroTTS } = await import('kokoro-js')
  // Each file's share of the download, added up, so the bar moves once across every file.
  const files = new Map()
  const tts = await KokoroTTS.from_pretrained(job.model, {
    dtype: job.dtype,
    device: 'cpu',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return
      files.set(p.file, { loaded: p.loaded, total: p.total })
      let loaded = 0
      let total = 0
      for (const f of files.values()) {
        loaded += f.loaded
        total += f.total
      }
      say({ type: 'download', progress: total ? loaded / total : 0, bytes: total })
    },
  })
  say({ type: 'ready' })
  for (const [index, line] of job.lines.entries()) {
    const audio = await tts.generate(line.text, { voice: line.voice })
    await audio.save(line.out)
    say({ type: 'line', index })
  }
  say({ type: 'done' })
} catch (error) {
  say({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  process.exit(1)
}
