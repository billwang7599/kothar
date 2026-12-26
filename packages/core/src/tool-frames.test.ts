import { describe, expect, it } from 'vitest'
import type { ChatEntry } from './shared.ts'
import { frameOf, isKotharTool, namesKotharTool, openCallOf, TOOL_FRAME_MAX_BYTES } from './tool-frames.ts'

const at = '2026-11-30T00:00:00.000Z'
const started = (toolId: string, name: string, input: unknown): ChatEntry => ({ at, type: 'tool.started', toolId, name, kind: 'mcp', summary: '', input })
const completed = (toolId: string): ChatEntry => ({ at, type: 'tool.completed', toolId, output: '', isError: false })

describe('tool frames', () => {
  it('knows Kothar’s tool by every engine’s name for it, and no other server’s', () => {
    expect(isKotharTool('mcp__kothar__fake__chart', 'fake__chart')).toBe(true)
    expect(isKotharTool('kothar_fake__chart', 'fake__chart')).toBe(true)
    expect(isKotharTool('fake__chart', 'fake__chart')).toBe(true)
    expect(isKotharTool('mcp__other__fake__chart', 'fake__chart')).toBe(false)
    expect(isKotharTool('mcp__kothar__fake__chart2', 'fake__chart')).toBe(false)
    expect(namesKotharTool('mcp__kothar__fake__chart', 'fake__chart')).toBe(true)
    expect(namesKotharTool('fake__chart', 'fake__chart')).toBe(false)
  })

  it('finds the open call with the same input, in any key order, in the latest turn only', () => {
    const entries: ChatEntry[] = [
      started('old', 'mcp__kothar__t', { a: 1 }),
      { at, type: 'user.message', text: 'again' },
      started('1', 'mcp__kothar__t', { a: 1, b: 2 }),
      started('2', 'mcp__kothar__t', { a: 3 }),
      started('3', 'mcp__kothar__t', { b: 2, a: 1 }),
      completed('3'),
    ]
    expect(openCallOf(entries, 't', { b: 2, a: 1 })).toBe('1')
    expect(openCallOf(entries, 't', { a: 3 })).toBe('2')
    expect(openCallOf(entries, 't', { a: 9 })).toBeUndefined()
    expect(openCallOf([started('x', 'mcp__kothar__t', '{"a":1}')], 't', { a: 1 })).toBe('x')
  })

  it('keeps a page’s parts it can use and refuses one too big', () => {
    expect(frameOf({ html: ' ' })).toBeUndefined()
    expect(frameOf({ html: '<p>', label: 'L', csp: { connectDomains: ['https://a.com', 3], other: ['x'] }, border: 'no', tool: { name: 'chart', inputSchema: 'bad' } })).toEqual({
      html: '<p>',
      label: 'L',
      csp: { connectDomains: ['https://a.com'] },
      tool: { name: 'chart' },
    })
    expect(() => frameOf({ html: 'x'.repeat(TOOL_FRAME_MAX_BYTES + 1) })).toThrow('over 5 MB')
  })
})
