import { expect, it } from 'vitest'
import { join, readWav, resample, writeWav } from './audio.ts'
import { parseScript, pieces, scriptRequest, spoken, MAX_SOURCE_CHARS } from './script.ts'

it('reads a script out of a fenced reply, keeping only real turns', () => {
  const script = parseScript('Here it is:\n```json\n{"title":"T","lines":[{"host":"A","text":"Hi"},{"host":"Theo","text":"Hey"},{"host":"A","text":"  "}]}\n```', 'Fallback')
  expect(script).toEqual({ title: 'T', lines: [{ host: 'A', text: 'Hi' }, { host: 'B', text: 'Hey' }] })
  expect(parseScript('{"lines":[{"host":"A","text":"a"},{"host":"B","text":"b"}]}', 'Fallback').title).toBe('Fallback')
  expect(() => parseScript('{"lines":[{"host":"A","text":"a"}]}', 'F')).toThrow('no conversation')
  expect(() => parseScript('no json', 'F')).toThrow('didn’t write a script')
})

it('takes Markdown and links out of what a voice reads', () => {
  expect(spoken('**Bold** and [a link](https://x.y) at https://a.b/c `code`')).toBe('Bold and a link at code')
})

it('cuts a long turn at sentence ends, never past the limit', () => {
  const text = 'One two three. '.repeat(40).trim()
  const cut = pieces(text, 100)
  expect(cut.length).toBeGreaterThan(1)
  for (const p of cut) expect(p.length).toBeLessThanOrEqual(100)
  expect(cut.join(' ')).toBe(text)
  expect(pieces('x'.repeat(250), 100).map((p) => p.length)).toEqual([100, 100, 50])
})

it('cuts a very long source so the call stays small', () => {
  expect(scriptRequest('T', 'a'.repeat(MAX_SOURCE_CHARS + 10))).toContain('[The rest of the source was cut for length.]')
})

it('joins WAVs with pauses, at one rate, reading 32-bit float WAVs as well as 16-bit ones', () => {
  const a = { rate: 24_000, samples: new Int16Array(240).fill(1000) }
  const back = readWav(writeWav(a))
  expect(back.rate).toBe(24_000)
  expect([...back.samples]).toEqual([...a.samples])

  // A float WAV as Kokoro writes it: format 3, 32 bits.
  const float = new Uint8Array(44 + 4 * 4)
  const view = new DataView(float.buffer)
  const tag = (at: number, s: string) => [...s].forEach((c, i) => (float[at + i] = c.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, 36 + 16, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 3, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 24_000, true)
  view.setUint32(28, 96_000, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 32, true)
  tag(36, 'data')
  view.setUint32(40, 16, true)
  for (const [i, v] of [0, 0.5, -1, 2].entries()) view.setFloat32(44 + i * 4, v, true)
  expect([...readWav(float).samples]).toEqual([0, 16384, -32767, 32767])

  const joined = join([{ pcm: a, pauseAfter: 0.01 }, { pcm: resample(a, 12_000), pauseAfter: 1 }], 24_000)
  // 240 + a 10 ms pause (240) + 240 again; the last part's pause is left off.
  expect(joined.samples.length).toBe(720)
  expect(joined.samples[300]).toBe(0)
})
