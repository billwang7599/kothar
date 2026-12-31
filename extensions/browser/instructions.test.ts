// Browser's instructions keep its rules and habits: some engines (Claude Code) show an agent only the browser_* tools'
// names until it looks one up, so these can't live only in the tools' descriptions.
import { expect, it } from 'vitest'
import { BROWSER_INSTRUCTIONS, YOUR_CHROME_INSTRUCTIONS } from './index.ts'

it('keeps the sign-in, password, tab and speed rules', () => {
  const text = `${BROWSER_INSTRUCTIONS} ${YOUR_CHROME_INSTRUCTIONS}`
  for (const rule of [
    'not a browser you start yourself',
    'Do several actions in one browser_act call with steps',
    'rather than taking snapshots until it shows',
    'take a screenshot only when how it looks matters',
    "Leave tabs browser_tabs marks as another chat's alone",
    "use it, and newTab only while you still need the page you're on",
    "Kothar closes tabs you've left",
    'call ask_user_in_browser: they do it themselves in their own Chrome',
    'Never ask them for passwords or codes, in the chat or anywhere else.',
    'call show_browser',
    "you can't see or touch their other tabs",
  ]) {
    expect(text, rule).toContain(rule)
  }
})
