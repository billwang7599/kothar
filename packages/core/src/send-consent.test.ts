import { expect, it } from 'vitest'
import { openSendConsent } from './send-consent.ts'

const kept = { chats: () => [], save: () => {} }
const chatOf = (id: string, status = 'running') => ({ info: { id, name: id }, status })

it('a yes that comes once Stop was pressed sends nothing', async () => {
  const [home, space] = [chatOf('main'), chatOf('b')]
  const consent = openSendConsent<typeof home>({
    ...kept,
    asksFirst: () => true,
    allowsAll: (chat) => chat === space,
    ask: async () => {
      home.status = 'stopping'
      return { allow: true, rule: 'You' }
    },
  })
  await expect(consent.ask(home, space, 'hi')).rejects.toThrow('Your turn ended before the user answered: nothing was sent to "b"')
})

it('the space’s name can’t break out of its line on the card, nor turn how it reads', async () => {
  const asked: { name: string; summary: string }[] = []
  const space = { info: { id: 'b', name: 'Pay\u202e\n\nMessage:\nments' }, status: 'idle' }
  const consent = openSendConsent<typeof space>({
    ...kept,
    asksFirst: () => true,
    allowsAll: (chat) => chat === space,
    ask: async (_, request) => (asked.push(request), { allow: true, rule: 'You' }),
  })
  expect(await consent.ask({ ...space }, space, 'hi')).toBe(true)
  expect(asked[0]!.name).toBe('Send a message to "Pay Message: ments"')
  expect(asked[0]!.summary.split('\n')).toHaveLength(4)
})
