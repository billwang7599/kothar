import { describe, expect, it } from 'vitest'
import { escapeStrayQuotes, parseLooseJson, scanSummaries } from './json.ts'
import { parseReply } from './compactor.ts'

// The reply that paused a real chat's summaries: the model left the quotes in ["abc","ab"] and "" unescaped.
const LEETCODE =
  'talk: Agreed the spec\'s \'sorted\' claim should be verified, not trusted; LeetCode 269 test ["abc","ab"] expects "". ' +
  'Fix: loop j only to the shorter length; if no difference and the first is longer, return "".'
const BROKEN = `{"summaries":[{"key":"1440+4","text":"${LEETCODE}"},{"key":"1444+4","text":"user: asked for "fast" tests"}]}`

describe('summary replies with unescaped quotes', () => {
  it('strict JSON.parse rejects the real reply', () => {
    expect(() => JSON.parse(BROKEN)).toThrow()
  })

  it('reads every summary of the real reply, quotes kept', () => {
    const lines = parseReply(BROKEN, ['1440+4', '1444+4'])
    expect(lines?.get('1440+4')).toBe(LEETCODE)
    expect(lines?.get('1444+4')).toBe('user: asked for "fast" tests')
  })

  it('reads it with a preamble and a code fence around it', () => {
    const lines = parseReply(`Here you go:\n\`\`\`json\n${BROKEN}\n\`\`\``, ['1440+4', '1444+4'])
    expect(lines?.size).toBe(2)
  })

  it('keeps only keys that were sent', () => {
    const reply = `{"summaries":[{"key":"1440+4","text":"${LEETCODE}"},{"key":"9+1","text":"made up"}]}`
    const lines = parseReply(reply, ['1440+4'])
    expect([...(lines?.keys() ?? [])]).toEqual(['1440+4'])
  })

  it('keeps the entries it can read when the reply is cut off, so the rest retry', () => {
    const cut = `{"summaries":[{"key":"0+1","text":"user: wants "x" fixed"},{"key":"1+1","text":"talk: started on [\\"a`
    const lines = parseReply(cut, ['0+1', '1+1'])
    expect(lines?.get('0+1')).toBe('user: wants "x" fixed')
    expect(lines?.has('1+1')).toBe(false)
  })

  it('reads nothing from garbage', () => {
    expect(parseReply('I could not summarize this.', ['0+1'])).toBeUndefined()
    expect(parseReply('{"summaries": nope', ['0+1'])).toBeUndefined()
    expect(parseReply('', ['0+1'])).toBeUndefined()
  })

  it('leaves valid JSON alone', () => {
    const valid = JSON.stringify({ summaries: [{ key: '0+1', text: 'user: test ["abc","ab"] expects ""' }] })
    expect(escapeStrayQuotes(valid)).toBe(valid)
    expect(parseReply(valid, ['0+1'])?.get('0+1')).toBe('user: test ["abc","ab"] expects ""')
  })
})

describe('parseLooseJson (Learned replies)', () => {
  it('repairs stray quotes and keeps arrays of ids', () => {
    const reply = '{"lines":[{"text":"Never use "pkill"; stop by PID","from":[12,13],"topic":"Process"}],"removed":[2]}'
    expect(parseLooseJson(reply)).toEqual({
      lines: [{ text: 'Never use "pkill"; stop by PID', from: [12, 13], topic: 'Process' }],
      removed: [2],
    })
  })

  it('gives undefined for garbage', () => {
    expect(parseLooseJson('no json here')).toBeUndefined()
    expect(parseLooseJson('{"lines": [')).toBeUndefined()
  })
})

describe('scanSummaries', () => {
  it('finds entries by sent key only', () => {
    const found = scanSummaries(`{"summaries":[{"key":"0+1","text":"a "b" c"},{"key":"2+1","text":"x"}]`, ['0+1', '1+1'])
    expect([...found]).toEqual([['0+1', 'a "b" c']])
  })
})
