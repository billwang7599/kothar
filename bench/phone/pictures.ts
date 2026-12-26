// Going back to a space whose chat has a picture near its end, for check.ts: it opens at its newest message each time,
// with the picture's room kept while it loads. A short chat, so it's drawn at once rather than in steps.
import type { Page } from 'playwright'
import { crc32, deflateSync } from 'node:zlib'

/** A plain grey PNG of this size. */
export function png(width: number, height: number) {
  const word = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n >>> 0)
    return b
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    return Buffer.concat([word(data.length), body, word(crc32(body))])
  }
  const head = Buffer.concat([word(width), word(height), Buffer.from([8, 0, 0, 0, 0])])
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height, 120))), chunk('IEND', Buffer.alloc(0))])
}

const RETURNS = 10

/** How wide the tool result's small pictures show, once they're in. */
async function thumbWidths(page: Page) {
  await page.waitForFunction(() => {
    const thumbs = [...document.querySelectorAll<HTMLImageElement>('[data-tool-images] img')]
    return thumbs.length === 2 && thumbs.every((t) => t.complete && t.naturalWidth > 0)
  })
  return page.evaluate(() => [...document.querySelectorAll('[data-tool-images] img')].map((t) => Math.round(t.getBoundingClientRect().width)))
}

/** How far below the view the chat's end is, once its pictures are in and nothing has moved for 20 frames. */
const restedGap = (page: Page) =>
  page.evaluate(async () => {
    const list = () => document.querySelector('[data-transcript-scroller]')!
    for (let still = 0, was = ''; still < 20; ) {
      await new Promise((r) => requestAnimationFrame(r))
      const pictures = [...list().querySelectorAll<HTMLImageElement>('[data-chat-image] img')]
      const now = `${list().scrollTop} ${list().scrollHeight} ${document.querySelectorAll('[data-sheet]').length}`
      still = now === was && pictures.length > 0 && pictures.every((p) => p.complete && p.offsetHeight > 0) ? still + 1 : 0
      was = now
    }
    return Math.round(list().scrollHeight - list().scrollTop - list().clientHeight)
  })

export async function picturesPass(page: Page, open: (space: string) => Promise<unknown>, spaces: { pictures: string; other: string }, expectThat: (ok: boolean, what: string) => void) {
  await open(spaces.pictures)
  expectThat((await restedGap(page)) <= 1, 'a chat with a picture opens at its newest message')
  const widths = await thumbWidths(page)
  // Something reading the layout as the picture loads, as Kothar's own code may at any moment: with the picture's space
  // shorter than the picture, the view was moved up right then, and 26 of 30 returns ended short of the bottom.
  await page.evaluate(() => {
    const read = () => {
      void document.querySelector('[data-transcript-scroller]')?.scrollHeight
      setTimeout(read, 5)
    }
    read()
  })
  const short: number[] = []
  for (let i = 0; i < RETURNS; i++) {
    await open(spaces.other)
    await open(spaces.pictures)
    const gap = await restedGap(page)
    if (gap > 1) short.push(gap)
  }
  expectThat(!short.length, `and again each time it's gone back to${short.length ? `: ${short.length} of ${RETURNS} stopped short, by ${short.join(', ')} px` : ''}`)
  const again = await thumbWidths(page)
  expectThat(String(widths) === '64,126' && String(again) === String(widths), `a tool result's small pictures are as wide as they first were (${widths} px, then ${again} px)`)
}
