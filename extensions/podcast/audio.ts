// Plain WAV files: what both voices write, joined into one episode with short pauses between lines. Only what `say`
// (16-bit PCM) and Kokoro (32-bit float) write is read; anything else is refused rather than played as noise.

export type Pcm = { rate: number; samples: Int16Array }

/** The samples of a 16-bit PCM WAV file (mono; a stereo file keeps its left channel). */
export function readWav(bytes: Uint8Array): Pcm {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file')
  let rate = 0
  let channels = 1
  let format = 0
  let bits = 0
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = tag(at)
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (id === 'fmt ') {
      format = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      rate = view.getUint32(body + 4, true)
      bits = view.getUint16(body + 14, true)
    } else if (id === 'data') {
      // 1 is PCM (`say`), 3 is 32-bit float (Kokoro); 0xfffe (extensible) carries either in some writers' output.
      const float = (format === 3 || format === 0xfffe) && bits === 32
      const pcm = (format === 1 || format === 0xfffe) && bits === 16
      if ((!float && !pcm) || !rate) throw new Error('Only 16-bit PCM or 32-bit float WAV is read')
      const width = bits / 8
      const end = Math.min(body + size, bytes.length)
      const frames = Math.floor((end - body) / (width * channels))
      const samples = new Int16Array(frames)
      for (let i = 0; i < frames; i++) {
        const at = body + i * width * channels
        samples[i] = float ? Math.round(Math.max(-1, Math.min(1, view.getFloat32(at, true))) * 32767) : view.getInt16(at, true)
      }
      return { rate, samples }
    }
    at = body + size + (size % 2)
  }
  throw new Error('The WAV file has no sound in it')
}

/** A 16-bit mono PCM WAV file of the samples. */
export function writeWav({ rate, samples }: Pcm): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const tag = (at: number, text: string) => [...text].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i]!, true)
  return bytes
}

/** Linear resampling, enough for speech moving between the voices' rates (Kokoro's 24 kHz, `say`'s own). */
export function resample(pcm: Pcm, rate: number): Pcm {
  if (pcm.rate === rate) return pcm
  const out = new Int16Array(Math.round((pcm.samples.length * rate) / pcm.rate))
  const step = pcm.rate / rate
  for (let i = 0; i < out.length; i++) {
    const at = i * step
    const left = Math.floor(at)
    const a = pcm.samples[left] ?? 0
    const b = pcm.samples[left + 1] ?? a
    out[i] = Math.round(a + (b - a) * (at - left))
  }
  return { rate, samples: out }
}

/** The parts one after another at `rate`, each followed by its pause (seconds), the last one's left off. */
export function join(parts: { pcm: Pcm; pauseAfter: number }[], rate: number): Pcm {
  const fitted = parts.map((p, i) => ({ samples: resample(p.pcm, rate).samples, pause: i === parts.length - 1 ? 0 : Math.round(p.pauseAfter * rate) }))
  const out = new Int16Array(fitted.reduce((n, p) => n + p.samples.length + p.pause, 0))
  let at = 0
  for (const p of fitted) {
    out.set(p.samples, at)
    at += p.samples.length + p.pause
  }
  return { rate, samples: out }
}

export const seconds = (pcm: Pcm) => pcm.samples.length / pcm.rate
