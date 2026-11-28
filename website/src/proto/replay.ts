// Plays back every [data-replay] session on the page. Each [data-step] has a sequence like "running:0 done:1000":
// the step takes each state in turn after that many ms. Text marked [data-stream] types in before the next state.
// The markup is already in its final state, so without JS (or with reduced motion) nothing here runs and the final
// frame stays. Replays pause off screen and when the page's pause button is pressed.

type Seq = [state: string, ms: number][]
interface Step {
  el: HTMLElement
  seq: Seq
  streams: { node: Text; full: string }[]
}

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
const roots = [...document.querySelectorAll<HTMLElement>('[data-replay]')]
let paused = false
const visible = new WeakMap<HTMLElement, boolean>()

const sleep = (ms: number, root: HTMLElement) =>
  new Promise<void>((done) => {
    let left = ms
    let last = performance.now()
    const tick = (now: number) => {
      if (!paused && visible.get(root) !== false && !document.hidden) left -= now - last
      last = now
      if (left <= 0) done()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })

function parse(root: HTMLElement): Step[] {
  return [...root.querySelectorAll<HTMLElement>('[data-step]')].map((el) => {
    const seq = (el.dataset.seq ?? 'on:0').split(/\s+/).map((p) => {
      const [s, ms] = p.split(':')
      return [s, Number(ms) || 0] as [string, number]
    })
    const streams: Step['streams'] = []
    el.querySelectorAll('[data-stream]').forEach((s) => {
      const walk = document.createTreeWalker(s, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) streams.push({ node: n as Text, full: n.textContent ?? '' })
    })
    return { el, seq, streams }
  })
}

function reset(steps: Step[]) {
  for (const s of steps) {
    s.el.dataset.state = 'hidden'
    for (const t of s.streams) t.node.textContent = ''
  }
}

function finish(steps: Step[]) {
  for (const s of steps) {
    s.el.dataset.state = s.seq[s.seq.length - 1][0]
    for (const t of s.streams) t.node.textContent = t.full
  }
}

async function stream(step: Step, root: HTMLElement) {
  step.el.classList.add('typing')
  for (const t of step.streams) {
    for (let i = 0; i <= t.full.length; i += 2) {
      t.node.textContent = t.full.slice(0, i)
      await sleep(28, root)
    }
    t.node.textContent = t.full
  }
  step.el.classList.remove('typing')
}

async function play(root: HTMLElement) {
  const steps = parse(root)
  reset(steps)
  root.classList.add('ready')
  await sleep(Number(root.dataset.offset) || 0, root)
  for (;;) {
    for (const step of steps) {
      await sleep(Number(step.el.dataset.delay) || 650, root)
      for (const [i, [state, ms]] of step.seq.entries()) {
        if (ms) await sleep(ms, root)
        step.el.dataset.state = state
        if (i === 0 && step.streams.length) await stream(step, root)
      }
    }
    await sleep(Number(root.dataset.hold) || 4500, root)
    root.classList.add('fading')
    await sleep(700, root)
    reset(steps)
    root.classList.remove('fading')
    await sleep(500, root)
  }
}

if (reduce) {
  roots.forEach((r) => {
    finish(parse(r))
    r.classList.add('ready')
  })
  document.querySelectorAll<HTMLElement>('[data-replay-toggle]').forEach((b) => (b.hidden = true))
} else {
  const io = new IntersectionObserver((entries) => entries.forEach((e) => visible.set(e.target as HTMLElement, e.isIntersecting)))
  roots.forEach((r) => {
    io.observe(r)
    void play(r)
  })
  document.querySelectorAll<HTMLButtonElement>('[data-replay-toggle]').forEach((b) =>
    b.addEventListener('click', () => {
      paused = !paused
      document.querySelectorAll<HTMLButtonElement>('[data-replay-toggle]').forEach((x) => {
        x.setAttribute('aria-pressed', String(paused))
        x.textContent = paused ? 'Play' : 'Pause'
      })
    }),
  )
}
