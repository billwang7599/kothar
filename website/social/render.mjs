#!/usr/bin/env node
// Renders kothar.sh's link preview from preview.html: a still PNG of each option, and for options that move an MP4
// (H.264, muted, the loop) and a GIF (for looking at only; no app plays a GIF preview reliably). Every frame is set
// with frame(t) and screenshotted, so a render is the same every time and never depends on the machine's speed.
//
//   node website/social/render.mjs [--out <dir>] [--only a,b,c] [--publish <option>]
//
// --out      where the options go (default website/social/out, which git ignores)
// --publish  also writes that option to website/public/social/ as the files Site.astro links (preview.png, and
//            preview.mp4 if it moves). Change PREVIEW_VERSION in Site.astro when they change, since Messages and
//            others cache a preview by its address.
//
// Needs: npm ci in website/ (the fonts), Playwright with Chromium (PLAYWRIGHT=<path to the playwright package> if it
// isn't resolvable from here), and ffmpeg with libx264 (FFMPEG=<path>, default ffmpeg on PATH).
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? fallback : args[i + 1]
}
const out = resolve(arg('out', join(here, 'out')))
const only = arg('only', 'a,b,c').split(',')
const publish = arg('publish', '')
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
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  for (const o of only) {
    await page.goto(`${pathToFileURL(join(here, 'preview.html')).href}?o=${o}`)
    await page.waitForFunction(() => window.preview)
    const { duration, poster } = await page.evaluate(() => ({ duration: window.preview.duration, poster: window.preview.poster }))
    const png = join(out, `preview-${o}.png`)
    await page.evaluate((t) => window.preview.frame(t), poster)
    await page.screenshot({ path: png })
    console.log(`${o}: ${png} (${await kb(png)})`)
    if (!duration) continue

    const frames = await mkdtemp(join(tmpdir(), `kothar-preview-${o}-`))
    try {
      const count = Math.round(duration * FPS)
      for (let n = 0; n < count; n++) {
        await page.evaluate((t) => window.preview.frame(t), n / FPS)
        await page.screenshot({ path: join(frames, `${String(n).padStart(4, '0')}.png`) })
      }
      const input = ['-y', '-framerate', String(FPS), '-i', join(frames, '%04d.png')]
      const mp4 = join(out, `preview-${o}.mp4`)
      // H.264 Main, yuv420p and faststart: what Messages, Discord and browsers all play. Flat colour compresses well.
      await run(FFMPEG, [
        ...input,
        '-c:v', 'libx264', '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-preset', 'veryslow', '-crf', '24',
        '-tune', 'animation', '-movflags', '+faststart', '-an', mp4,
      ])
      const gif = join(out, `preview-${o}.gif`)
      await run(FFMPEG, [
        ...input,
        '-vf', 'fps=15,scale=600:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=48[p];[b][p]paletteuse=dither=none',
        '-loop', '0', gif,
      ])
      console.log(`${o}: ${mp4} (${await kb(mp4)}), ${gif} (${await kb(gif)})`)
    } finally {
      await rm(frames, { recursive: true, force: true })
    }
  }
} finally {
  await browser.close()
}

if (publish) {
  const dest = join(here, '..', 'public', 'social')
  await mkdir(dest, { recursive: true })
  await copyFile(join(out, `preview-${publish}.png`), join(dest, 'preview.png'))
  try {
    await copyFile(join(out, `preview-${publish}.mp4`), join(dest, 'preview.mp4'))
  } catch {}
  console.log(`published ${publish} to ${dest}`)
}
