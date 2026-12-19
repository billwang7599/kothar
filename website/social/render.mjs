#!/usr/bin/env node
// Renders kothar.sh's link preview from preview.html: the still PNG, the MP4 loop (H.264, muted) and a GIF (for
// looking at only; no app plays a GIF preview reliably). Every frame is set with frame(t) and screenshotted, so a
// render is the same every time and never depends on the machine's speed.
//
//   node website/social/render.mjs [--out <dir>] [--publish]
//
// --out      where the files go (default website/social/out, which git ignores)
// --publish  also writes the still and the loop to website/public/social/ as the files the site links (preview.png,
//            preview.mp4). Bump VERSION in src/lib/social.mjs when they change, since Messages and others cache a
//            preview by its address.
//
// Needs: npm ci in website/ (the fonts), Playwright with Chromium (PLAYWRIGHT=<path to the playwright package> if it
// isn't resolvable from here), and ffmpeg with libx264 (FFMPEG=<path>, default ffmpeg on PATH).
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { browserLock } from '../../scripts/ci-lock.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? fallback : args[i + 1]
}
const out = resolve(arg('out', join(here, 'out')))
const publish = args.includes('--publish')
const FPS = 30
const FFMPEG = process.env.FFMPEG || 'ffmpeg'

const { chromium } = await import(process.env.PLAYWRIGHT ? pathToFileURL(join(process.env.PLAYWRIGHT, 'index.mjs')).href : 'playwright')

const run = (cmd, argv) =>
  new Promise((ok, fail) => {
    const p = spawn(cmd, argv, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', fail)
    p.on('close', (code) => (code === 0 ? ok() : fail(new Error(`${cmd} exited ${code}\n${err.slice(-2000)}`))))
  })
const kb = async (file) => `${Math.round((await stat(file)).size / 1024)} KB`

await mkdir(out, { recursive: true })
const png = join(out, 'preview.png')
const mp4 = join(out, 'preview.mp4')
const gif = join(out, 'preview.gif')
// Shared browser lock on kothar-ci: waits while a timed perf run has the machine (scripts/ci-lock.mjs).
await browserLock()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.goto(pathToFileURL(join(here, 'preview.html')).href)
  await page.waitForFunction(() => window.preview)
  const { duration, poster } = await page.evaluate(() => ({ duration: window.preview.duration, poster: window.preview.poster }))
  await page.evaluate((t) => window.preview.frame(t), poster)
  // The glow's gradients make a full-colour screenshot about 330 KB; 256 colours with a fine ordered dither look the
  // same and come to about 170 KB, under WhatsApp's 300 KB.
  const raw = join(out, 'preview-raw.png')
  await page.screenshot({ path: raw })
  await run(FFMPEG, [
    '-y', '-i', raw,
    '-vf', 'split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=3',
    '-pred', 'mixed', '-compression_level', '100', png,
  ])
  await rm(raw)
  console.log(`${png} (${await kb(png)})`)

  const frames = await mkdtemp(join(tmpdir(), 'kothar-preview-'))
  try {
    const count = Math.round(duration * FPS)
    for (let n = 0; n < count; n++) {
      await page.evaluate((t) => window.preview.frame(t), n / FPS)
      await page.screenshot({ path: join(frames, `${String(n).padStart(4, '0')}.png`) })
    }
    const input = ['-y', '-framerate', String(FPS), '-i', join(frames, '%04d.png')]
    // H.264 Main, yuv420p and faststart: what Messages, Discord and browsers all play.
    await run(FFMPEG, [
      ...input,
      '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-preset', 'veryslow', '-crf', '20',
      '-tune', 'animation', '-movflags', '+faststart', '-an', mp4,
    ])
    await run(FFMPEG, [
      ...input,
      '-vf', 'fps=15,scale=600:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none',
      '-loop', '0', gif,
    ])
    console.log(`${mp4} (${await kb(mp4)}), ${gif} (${await kb(gif)})`)
  } finally {
    await rm(frames, { recursive: true, force: true })
  }
} finally {
  await browser.close()
}

if (publish) {
  const dest = join(here, '..', 'public', 'social')
  await mkdir(dest, { recursive: true })
  await copyFile(png, join(dest, 'preview.png'))
  await copyFile(mp4, join(dest, 'preview.mp4'))
  console.log(`published to ${dest}`)
}
