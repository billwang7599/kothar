// The two voices an episode can be read in, both on this computer:
// - natural: Kokoro (https://huggingface.co/hexgrad/Kokoro-82M), a small open voice model (Apache 2.0). kokoro-js is
//   installed with npm into the extension's own folder, and the model downloaded from Hugging Face, the first time;
//   both are shared by every space. It runs in a process of its own (kokoro-worker.mjs), on Node.
// - mac: macOS's own `say`, with no download, which sounds flatter. Used when natural voices are off, or can't be
//   installed (no npm, as in the packaged app on a computer without Node.js).
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionHost } from '@kothar/extension-api'
import type { Host } from './script.ts'

export type SpeakJob = { text: string; host: Host; out: string }
// download: the model coming down (progress 0 to 1); install: the voice's code being installed (no progress);
// speaking: a line done (progress: lines done / lines).
export type VoiceProgress = { phase: 'install' | 'download' | 'speaking'; progress?: number }
export type Voice = {
  id: 'natural' | 'mac'
  speak(jobs: SpeakJob[], report: (p: VoiceProgress) => void, signal: AbortSignal): Promise<void>
}
export type Voices = { natural: Voice; mac: Voice }

// Thrown when natural voices can't be set up on this computer at all, so the episode falls back to the Mac's.
export class VoiceUnavailable extends Error {}

export const KOKORO_PACKAGE = 'kokoro-js@1.2.1'
export const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX'
// 8-bit weights: about 90 MB (with the voices and the code that runs it, about 330 MB on disk), and close to the full
// model's sound for speech.
export const KOKORO_DTYPE = 'q8'
export const KOKORO_VOICES: Record<Host, string> = { A: 'af_heart', B: 'am_michael' }

// Mac voices in order of preference for each host: the newer, fuller ones first, then the ones every Mac has.
const MAC_VOICES: Record<Host, string[]> = {
  A: ['Ava (Premium)', 'Ava (Enhanced)', 'Zoe (Premium)', 'Zoe (Enhanced)', 'Samantha (Enhanced)', 'Ava', 'Samantha', 'Karen'],
  B: ['Evan (Premium)', 'Evan (Enhanced)', 'Tom (Enhanced)', 'Daniel (Enhanced)', 'Evan', 'Daniel', 'Tom', 'Fred'],
}

const WORKER = fileURLToPath(new URL('./kokoro-worker.mjs', import.meta.url))
const MINUTE = 60_000

/** The voices on this computer, kept under dir (the extension's own folder, shared by every space). */
export function createVoices(host: ExtensionHost, dir: string): Voices {
  const kokoroDir = join(dir, 'kokoro')
  let macPick: Promise<Record<Host, string | undefined>> | undefined

  const macVoices = () =>
    (macPick ??= host.run('/usr/bin/say', ['-v', '?'], { timeoutMs: MINUTE }).then(({ stdout }) => {
      // "Ava (Premium)       en_US    # Hello…": the name runs up to the locale.
      const names = new Set(stdout.split('\n').map((l) => l.match(/^(.+?)\s{2,}[a-z]{2}_[A-Z]{2}/)?.[1]?.trim()).filter(Boolean))
      const pick = (host: Host) => MAC_VOICES[host].find((v) => names.has(v))
      return { A: pick('A'), B: pick('B') }
    }))

  const mac: Voice = {
    id: 'mac',
    async speak(jobs, report, signal) {
      if (process.platform !== 'darwin') throw new VoiceUnavailable('The built-in voices need macOS')
      const voices = await macVoices()
      for (const [index, job] of jobs.entries()) {
        if (signal.aborted) throw new Error('Stopped')
        const text = `${job.out}.txt`
        writeFileSync(text, job.text)
        const voice = voices[job.host]
        const args = [...(voice ? ['-v', voice] : []), '-f', text, '-o', job.out, '--file-format=WAVE', '--data-format=LEI16@24000']
        const { code, stderr } = await host.run('/usr/bin/say', args, { timeoutMs: 5 * MINUTE })
        if (code !== 0) throw new Error(`The Mac's voice failed: ${stderr.trim() || `exit ${code}`}`)
        report({ phase: 'speaking', progress: (index + 1) / jobs.length })
      }
    },
  }

  const installed = () => existsSync(join(kokoroDir, 'node_modules', 'kokoro-js', 'package.json'))

  const install = async () => {
    mkdirSync(kokoroDir, { recursive: true })
    if (!existsSync(join(kokoroDir, 'package.json'))) writeFileSync(join(kokoroDir, 'package.json'), '{ "private": true }\n')
    const result = await host.run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', KOKORO_PACKAGE], { cwd: kokoroDir, timeoutMs: 20 * MINUTE })
    // A command that isn't there comes back with no exit code and spawn's ENOENT.
    if (result.code === null && /ENOENT/.test(result.stderr)) throw new VoiceUnavailable('Natural voices need npm (part of Node.js), which isn’t installed')
    if (result.code !== 0) throw new Error(`Couldn’t install the natural voices: ${result.stderr.trim().split('\n').at(-1) || `exit ${result.code}`}`)
    prune(join(kokoroDir, 'node_modules', 'onnxruntime-node', 'bin'))
  }

  const natural: Voice = {
    id: 'natural',
    async speak(jobs, report, signal) {
      if (!installed()) {
        report({ phase: 'install' })
        await install()
      }
      if (signal.aborted) throw new Error('Stopped')
      // A fresh copy beside kokoro-js, so it imports the installed packages.
      const worker = join(kokoroDir, 'worker.mjs')
      copyFileSync(WORKER, worker)
      const jobFile = join(kokoroDir, `job-${host.now().getTime()}.json`)
      const lines = jobs.map((j) => ({ text: j.text, voice: KOKORO_VOICES[j.host], out: j.out }))
      writeFileSync(jobFile, JSON.stringify({ cacheDir: join(kokoroDir, 'models'), model: KOKORO_MODEL, dtype: KOKORO_DTYPE, lines }))
      // Node runs it: Node itself under `npm run dev`, Electron's own as Node in the app.
      const child = await host.spawn(process.execPath, [worker, jobFile], { cwd: kokoroDir, env: { ELECTRON_RUN_AS_NODE: '1' } })
      await new Promise<void>((resolve, reject) => {
        let failed: string | undefined
        let buffer = ''
        const stop = () => child.stop()
        signal.addEventListener('abort', stop, { once: true })
        child.onOutput((chunk) => {
          buffer += chunk
          let at
          while ((at = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, at)
            buffer = buffer.slice(at + 1)
            let message: { type?: string; progress?: number; index?: number; message?: string }
            try {
              message = JSON.parse(line)
            } catch {
              continue
            }
            if (message.type === 'download') report({ phase: 'download', progress: message.progress })
            else if (message.type === 'line') report({ phase: 'speaking', progress: ((message.index ?? 0) + 1) / jobs.length })
            else if (message.type === 'error') failed = message.message
          }
        })
        child.onExit((code, stderrTail) => {
          signal.removeEventListener('abort', stop)
          if (signal.aborted) reject(new Error('Stopped'))
          else if (code === 0) resolve()
          else reject(new Error(`The natural voice failed: ${failed ?? (stderrTail.trim().split('\n').at(-1) || `exit ${code}`)}`))
        })
      })
    },
  }

  return { natural, mac }
}

/**
 * ONNX Runtime ships its engine for every system (bin/napi-v3/<platform>/<arch>, about 210 MB); only this computer's is
 * ever loaded, so the others go, about 180 MB.
 */
export function prune(bin: string, platform: string = process.platform, arch: string = process.arch) {
  if (!existsSync(bin)) return
  for (const napi of readdirSync(bin)) {
    const platforms = join(bin, napi)
    if (!existsSync(join(platforms, platform, arch))) continue
    for (const p of readdirSync(platforms)) {
      if (p !== platform) rmSync(join(platforms, p), { recursive: true, force: true })
      else for (const a of readdirSync(join(platforms, p))) if (a !== arch) rmSync(join(platforms, p, a), { recursive: true, force: true })
    }
  }
}

/** The episode squeezed from WAV to AAC (.m4a) with macOS's afconvert, about a tenth the size; elsewhere it stays WAV. */
export async function encode(host: ExtensionHost, wav: string, m4a: string): Promise<'m4a' | 'wav'> {
  if (process.platform !== 'darwin') return 'wav'
  const { code } = await host.run('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '64000', wav, m4a], { timeoutMs: 5 * MINUTE })
  return code === 0 && existsSync(m4a) ? 'm4a' : 'wav'
}
