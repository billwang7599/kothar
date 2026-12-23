// How zoom's arguments work moved out of the instructions (ZOOM_INSTRUCTIONS keeps the rules) into zoom's own
// description, which an agent reads when it calls the tool: nothing about them may get lost on the way.
import { expect, it } from 'vitest'
import { createMemoryExtension } from './index.ts'
import { ZOOM_PAGE_CHARS } from './tree.ts'

it("describes zoom's arguments in full: opening a line, zooming out, pages, and a reply's tool calls", () => {
  const zoom = createMemoryExtension().tools!.find((tool) => tool.name === 'zoom')!
  expect(zoom.description).toContain('zoom(id, n) gives the two lines of n/2 under line id+n')
  expect(zoom.description).toContain('n a power of 2 and id a multiple of n, so you can zoom out too')
  expect(zoom.description).toContain(`in pages of ${ZOOM_PAGE_CHARS.toLocaleString('en-US')} characters (offset and limit pick a part)`)
  expect(zoom.description).toContain("tools: true with n=1 adds the tool calls and output of reply id's turn")
})
