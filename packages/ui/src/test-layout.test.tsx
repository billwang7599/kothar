// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { fakeClock } from './test-layout.ts'

afterEach(() => void vi.useRealTimers())

test.each([undefined, { toFake: ['setInterval', 'clearInterval'] as const }])(
  'animation frames still come after a fake clock during which one was asked for (%o)',
  async (options) => {
    // As Motion does: the function kept from before the clock was faked.
    const frame = window.requestAnimationFrame
    const seen = vi.fn()
    fakeClock(options && { toFake: [...options.toFake] })
    frame(seen)
    vi.useRealTimers()
    await vi.waitFor(() => expect(seen).toHaveBeenCalled())
  },
)
