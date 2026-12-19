// Settings → Memory → Older messages: each mode's label is its plain name; what it does lives in the row's subtitle.
import { describe, expect, it } from 'vitest'
import { createMemoryExtension } from './index.ts'

describe('Older messages', () => {
  const setting = createMemoryExtension().settings!.find((s) => s.key === 'mode')!
  const options = setting.type === 'select' ? setting.options : []

  it('names the default mode just "Summary tree", with no aside in the label', () => {
    expect(options.map((o) => o.label)).toEqual(['Summary tree', 'Rolling summary'])
    for (const { label } of options) expect(label).not.toMatch(/[()]/)
  })

  it('keeps the explanation (agents can zoom into it) in the row’s subtitle', () => {
    expect(setting.description).toMatch(/Summary tree \(the default\).*zoom into/)
  })
})
