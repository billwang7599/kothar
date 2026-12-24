/// <reference types="remark-parse" />
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfm } from 'micromark-extension-gfm'
import { math, type Options as MathOptions } from 'micromark-extension-math'
import type { Processor } from 'unified'

// remark-gfm and remark-math, reading only. Those plugins also register how to write GFM and math back out as Markdown,
// and that pulls in mdast-util-to-markdown (about 17 kB of launch code) for a window that never turns a tree back into
// Markdown. These register the same syntax and the same tree-building as theirs, without the writing half.

// The extensions are plain, stateless tables of constructs and handlers, so each is built once and shared by every
// processor: gfm() alone combines five extensions, which is real work to repeat.
let gfmSyntax: ReturnType<typeof gfm> | undefined
let gfmTree: ReturnType<typeof gfmFromMarkdown> | undefined
const mathSyntax = new Map<boolean | null | undefined, ReturnType<typeof math>>()
let mathTree: ReturnType<typeof mathFromMarkdown> | undefined

/** GFM (tables, task lists, strikethrough, autolinks, footnotes), read only: remark-gfm without its Markdown writer. */
export function remarkGfmRead(this: Processor) {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push((gfmSyntax ??= gfm()))
  ;(data.fromMarkdownExtensions ??= []).push((gfmTree ??= gfmFromMarkdown()))
}

/** $…$ and $$…$$ math, read only: remark-math without its Markdown writer. */
export function remarkMathRead(this: Processor, options?: MathOptions) {
  const data = this.data()
  // singleDollarTextMath is math's only option.
  const single = options?.singleDollarTextMath
  let syntax = mathSyntax.get(single)
  if (!syntax) mathSyntax.set(single, (syntax = math(options)))
  ;(data.micromarkExtensions ??= []).push(syntax)
  ;(data.fromMarkdownExtensions ??= []).push((mathTree ??= mathFromMarkdown()))
}
