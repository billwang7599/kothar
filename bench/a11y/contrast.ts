// Text contrast for the accessibility check. axe-core alone went blind here: it passed #ccc text on white. Three things
// keep it seeing, and `plantCheck` proves on every run that it still does:
//
// 1. axe leaves out text its ancestors clip away. Kothar's surfaces are fixed, so <body> is 0 px high with its overflow
//    hidden, and nearly every text looked clipped. <body> gets its height while axe reads.
// 2. A pseudo-element behind a text (the shade at the sidebar's edge) makes axe answer "can't tell" for all of it, so it
//    reads the colours without pseudo-elements.
// 3. Any other "can't tell" (a picked row's sliding highlight, a gradient, a see-through layer) is never dropped: the
//    text is measured from what the window really paints behind it. Only text another layer covers is left out, and
//    counted; the surface that shows it checks it.
import type { Page } from 'playwright'

type Node = { target: string; first: string; html: string; summary: string }
export type Read = {
  violations: { rule: string; impact: string; help: string; nodes: Node[] }[]
  /** Texts measured, by axe or from pixels. */
  measured: number
  /** Texts behind another layer, or scrolled out of sight. */
  covered: number
}

/** The attribute a text to measure from pixels carries meanwhile, with its number. */
const MARK = 'data-contrast-text'

/** Runs axe on the page as it stands, with its contrast check able to see. axe must already be in the page. */
export async function readPage(page: Page, rules: object): Promise<Read> {
  const { unsure, ...read } = await page.evaluate(
    async ({ rules, MARK }) => {
      const axe = (window as any).axe
      const short = (n: any) => ({ target: n.target.join(' '), first: n.target[0], html: n.html.slice(0, 200), summary: (n.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 300) })
      const contrastIn = (list: any[]) => list.filter((rule) => rule.id === 'color-contrast').flatMap((rule) => rule.nodes)
      const height = document.body.style.height
      document.body.style.height = '100vh'
      let result: any
      try {
        const options = { ...axe._audit.checks['color-contrast'].options, ignorePseudo: true }
        result = await axe.run(document, { ...rules, checks: { 'color-contrast': { options } }, resultTypes: ['violations', 'incomplete', 'passes'] })
      } finally {
        document.body.style.height = height
      }
      const unsure: Node[] = []
      for (const node of contrastIn(result.incomplete)) {
        // Nothing to read: an empty field, or a lone "·" between two words.
        if (['emptyValue', 'shortTextContent'].includes(node.any[0]?.data?.messageKey)) continue
        // Text of the page under an open dialog gets no mark, so it counts as covered.
        const el = document.querySelector(node.target[0])
        if (!el?.closest('[data-aria-hidden="true"], [inert]')) el?.setAttribute(MARK, String(unsure.length))
        unsure.push(short(node))
      }
      return {
        violations: result.violations.map((v: any) => ({ rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map(short) })) as Read['violations'],
        measured: contrastIn(result.passes).length + contrastIn(result.violations).length,
        covered: 0,
        unsure,
      }
    },
    { rules, MARK },
  )
  if (!unsure.length) return read
  const seen = await fromPixels(page)
  const faint: Node[] = []
  unsure.forEach((node, i) => {
    const text = seen.find((s) => s.id === String(i))
    if (!text) return void read.covered++
    read.measured++
    if (text.ratio < text.needs) faint.push({ ...node, summary: `Contrast of ${text.ratio.toFixed(2)}, measured from pixels (${text.color} on ${text.behind}). Expected ${text.needs}:1` })
  })
  if (faint.length) read.violations.push({ rule: 'color-contrast', impact: 'serious', help: 'Text must stand out from what is painted behind it', nodes: faint })
  return read
}

type Measured = { id: string; ratio: number; needs: number; color: string; behind: string }

/** Each marked text in sight, against what the window paints behind it: its ink is hidden, and the window photographed. */
async function fromPixels(page: Page): Promise<Measured[]> {
  const texts = await page.evaluate((MARK) => {
    // Layers that ignore the pointer cover text too.
    const all = document.head.appendChild(document.createElement('style'))
    all.textContent = '*, *::before, *::after { pointer-events: auto !important }'
    const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    /** Any CSS colour as red, green, blue (0-255) and alpha (0-1). */
    const rgba = (color: string) => {
      pen.clearRect(0, 0, 1, 1)
      pen.fillStyle = color
      pen.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const covers = (el: Element) => {
      const cs = getComputedStyle(el)
      return rgba(cs.backgroundColor)[3] > 0.3 || cs.backdropFilter !== 'none' || el.matches('img, canvas, video, iframe')
    }
    /** The part of the window an element's text can show in: what every ancestor that clips leaves of it. */
    const room = (el: Element) => {
      let [left, top, right, bottom] = [0, 0, innerWidth, innerHeight]
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const cs = getComputedStyle(e)
        const r = e.getBoundingClientRect()
        if (cs.display === 'inline') continue
        if (cs.overflowX !== 'visible') [left, right] = [Math.max(left, r.left), Math.min(right, r.right)]
        if (cs.overflowY !== 'visible') [top, bottom] = [Math.max(top, r.top), Math.min(bottom, r.bottom)]
      }
      return { left, top, right, bottom }
    }
    const texts = [...document.querySelectorAll<HTMLElement>(`[${MARK}]`)].map((el) => {
      const lines: number[][] = []
      const shown = room(el)
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        // Only the element's own text: a child's has colours of its own, and axe asks about it by itself.
        if (walk.currentNode.parentElement !== el || !walk.currentNode.textContent!.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(walk.currentNode)
        for (const r of range.getClientRects()) {
          const [left, top] = [Math.max(r.left, shown.left), Math.max(r.top, shown.top)]
          const [width, height] = [Math.min(r.right, shown.right) - left, Math.min(r.bottom, shown.bottom) - top]
          const [x, y] = [left + width / 2, top + height / 2]
          if (width < 2 || height < 2) continue
          const stack = document.elementsFromPoint(x, y)
          const at = stack.indexOf(el)
          if (at >= 0 && !stack.slice(0, at).some(covers)) lines.push([left, top, width, height])
        }
      }
      const cs = getComputedStyle(el)
      const color = rgba(cs.color)
      for (let e: Element | null = el; e; e = e.parentElement) color[3] *= Number(getComputedStyle(e).opacity)
      const size = parseFloat(cs.fontSize)
      // Large text, and signs with no letter or digit in them (a ✓, ↑↓), need 3:1 as icons do; other text 4.5:1.
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700) || !/[\p{L}\p{N}]/u.test(el.textContent!)
      return { id: el.getAttribute(MARK)!, lines, color, needs: large ? 3 : 4.5 }
    })
    all.textContent = `[${MARK}] { color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; transition: none !important }`
    all.id = 'contrast-ink'
    return texts.filter((t) => t.lines.length)
  }, MARK)
  try {
    if (!texts.length) return []
    const shot = (await page.screenshot({ animations: 'disabled' })).toString('base64')
    return await page.evaluate(
      async ({ shot, texts }) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob())
        const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!
        canvas.drawImage(image, 0, 0)
        const scale = image.width / innerWidth
        const light = (rgb: number[]) => {
          const [r, g, b] = rgb.map((c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const hex = (rgb: number[]) => '#' + rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')
        return texts.map(({ id, lines, color, needs }) => {
          const all: { ratio: number; ink: number[]; paper: number[] }[] = []
          for (const [x, y, w, h] of lines) {
            const { data } = canvas.getImageData(Math.round(x * scale), Math.round(y * scale), Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)))
            for (let i = 0; i < data.length; i += 4 * 7) {
              if (!data[i + 3]) continue // outside the window
              const paper = [data[i], data[i + 1], data[i + 2]]
              const ink = paper.map((c, n) => c * (1 - color[3]) + color[n] * color[3])
              const [hi, lo] = [light(ink), light(paper)].sort((a, b) => b - a)
              all.push({ ratio: (hi + 0.05) / (lo + 0.05), ink, paper })
            }
          }
          // The worst tenth, not the worst pixel: a line's box can touch a border.
          const at = all.sort((a, b) => a.ratio - b.ratio)[Math.floor(all.length / 10)]
          return { id, ratio: at.ratio, needs, color: hex(at.ink), behind: hex(at.paper) }
        })
      },
      { shot, texts },
    )
  } finally {
    await page.evaluate((MARK) => {
      document.getElementById('contrast-ink')?.remove()
      for (const el of document.querySelectorAll(`[${MARK}]`)) el.removeAttribute(MARK)
    }, MARK)
  }
}

/** Failures, [] when it sees: plants text that is too faint in the chat, plainly and over a gradient, which axe can't tell about. */
export async function plantCheck(page: Page, rules: object): Promise<string[]> {
  await page.evaluate(() => {
    const spot = document.querySelector('[data-feed-article] li')!
    for (const [id, background] of [['planted-plain', 'none'], ['planted-gradient', 'linear-gradient(var(--bg), var(--bg))']]) {
      const text = spot.appendChild(document.createElement('p'))
      text.id = id
      text.textContent = 'Too faint to read'
      text.style.cssText = `color: color-mix(in srgb, var(--text) 25%, var(--bg)); background-image: ${background}`
    }
  })
  try {
    const { violations } = await readPage(page, rules)
    const caught = violations.filter((v) => v.rule === 'color-contrast').flatMap((v) => v.nodes.map((n) => n.target))
    return ['planted-plain', 'planted-gradient']
      .filter((id) => !caught.includes(`#${id}`))
      .map((id) => `the contrast check is blind: it passed text planted at about 1.6:1 (${id}); see a11y/contrast.ts`)
  } finally {
    await page.evaluate(() => document.querySelectorAll('[id^=planted-]').forEach((el) => el.remove()))
  }
}
