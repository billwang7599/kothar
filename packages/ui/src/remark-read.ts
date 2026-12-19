/// <reference types="remark-parse" />
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math, type Options as MathOptions } from 'micromark-extension-math'
import type { Processor } from 'unified'

// remark-gfm and remark-math, reading only. Those plugins also register how to write GFM and math back out as Markdown,
// and that pulls in mdast-util-to-markdown (about 17 kB of launch code) for a window that never turns a tree back into
// Markdown. These register the same syntax and the same tree-building as theirs, without the writing half.

/** GFM (tables, task lists, strikethrough, autolinks, footnotes), read only: remark-gfm without its Markdown writer. */
export function remarkGfmRead(this: Processor) {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push(gfm())
  ;(data.fromMarkdownExtensions ??= []).push(gfmFromMarkdown())
}

/** $…$ and $$…$$ math, read only: remark-math without its Markdown writer. */
export function remarkMathRead(this: Processor, options?: MathOptions) {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push(math(options))
  ;(data.fromMarkdownExtensions ??= []).push(mathFromMarkdown())
}
