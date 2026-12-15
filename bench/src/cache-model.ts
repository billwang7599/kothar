// Anthropic's prompt cache, as Claude Code 2.1.319 uses it, for the replay. No model runs: each call is a list of
// content blocks, and this works out which of its tokens are read from the cache, written to it, or sent uncached.
//
// How the cache works (Anthropic's prompt-caching docs, and the requests Claude Code sends, captured once through a
// local proxy; see README "The cache model"):
//   - The prompt is tools, then system, then messages. A block marked with cache_control is a breakpoint: the prefix up
//     to it is written to the cache (if it isn't there yet) and can be read back by any later request whose prefix
//     matches byte for byte, in any session on the same account.
//   - A later request finds a cached prefix only at a block boundary, checking each of its breakpoints and up to
//     LOOKBACK_BLOCKS boundaries before it. Only prefixes that an earlier request marked are ever in the cache.
//   - A prefix shorter than MIN_CACHEABLE_TOKENS isn't cached at all.
//   - Claude Code marks: the tools and the first system block, the last system block (where --append-system-prompt
//     lands), and the last block of the last two messages. On a Claude subscription its marks are 1 hour by default;
//     CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL=5m makes the message marks 5 minutes.
//   - Entries are assumed never to expire: every message in the frozen conversations comes within the TTL of the one
//     before it. (Real chats with long pauses lose more of the cache, on both sides.)
import { createHash } from 'node:crypto'

export const MIN_CACHEABLE_TOKENS = 1024
export const LOOKBACK_BLOCKS = 20

// Claude Sonnet 5.5, US$ per million tokens, fitted to the cost Claude Code reports (total_cost_usd) for 52 live turns
// and two one-shot calls (max error 0.05%): plain input 2, a 5-minute cache write 2.5 (1.25×), a 1-hour write 4 (2×),
// a cache read 0.10 (0.05×), output 10.
export const PRICES = { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 } as const

export type Ttl = '5m' | '1h'
export type Block = { key: string; tokens: number; mark?: Ttl }
export type CallTokens = { total: number; read: number; write5m: number; write1h: number; uncached: number }

export const costOf = (t: Omit<CallTokens, 'total'>) =>
  (t.uncached * PRICES.input + t.write5m * PRICES.write5m + t.write1h * PRICES.write1h + t.read * PRICES.read) / 1e6

/** One account's cache, shared by every session of a side (a fresh session reads what the last one wrote). */
export function openPromptCache() {
  const stored = new Set<string>()
  return {
    call(blocks: Block[]): CallTokens {
      const keys: string[] = []
      const ends: number[] = []
      let key = ''
      let end = 0
      for (const block of blocks) {
        key = createHash('sha1').update(key).update('\0').update(block.key).digest('hex')
        end += block.tokens
        keys.push(key)
        ends.push(end)
      }
      const total = end
      const marks = blocks.flatMap((block, i) => (block.mark ? [i] : []))
      const last = marks.at(-1)
      if (last === undefined || ends[last]! < MIN_CACHEABLE_TOKENS) return { total, read: 0, write5m: 0, write1h: 0, uncached: total }
      let hit = -1
      for (const mark of marks) {
        for (let j = mark; j >= Math.max(0, mark - LOOKBACK_BLOCKS); j--) {
          if (stored.has(keys[j]!)) {
            hit = Math.max(hit, j)
            break
          }
        }
      }
      const read = hit >= 0 ? ends[hit]! : 0
      let write5m = 0
      let write1h = 0
      // What isn't read, up to the last mark, is written; each stretch at the TTL of the mark that ends it.
      let from = hit + 1
      for (const mark of marks) {
        if (mark < from) continue
        const tokens = ends[mark]! - (from > 0 ? ends[from - 1]! : 0)
        if (blocks[mark]!.mark === '5m') write5m += tokens
        else write1h += tokens
        from = mark + 1
      }
      for (const mark of marks) if (ends[mark]! >= MIN_CACHEABLE_TOKENS) stored.add(keys[mark]!)
      return { total, read, write5m, write1h, uncached: total - ends[last]! }
    },
  }
}

/** Claude Code's message marks: the last block of each of the last two messages (each block here is one message). */
export function markLastTwo(blocks: Block[], firstMessage: number, ttl: Ttl): Block[] {
  return blocks.map((block, i) => (i >= Math.max(firstMessage, blocks.length - 2) ? { ...block, mark: ttl } : block))
}
