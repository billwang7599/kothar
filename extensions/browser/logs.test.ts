import { expect, it } from 'vitest'
import { ConsoleLog, NetworkLog } from './logs.ts'

it('keeps only the start of a huge console message, data: URL or sent body, and shows them the same', () => {
  const huge = `start ${'x'.repeat(5_000_000)}`
  const log = new ConsoleLog()
  log.api({ type: 'log', args: [{ type: 'string', value: huge }] }, 'https://shop.test/')
  expect(log.entries[0]!.text.length).toBe(20_000)
  expect(log.lines('all', 10).lines).toEqual([`[log] ${huge.slice(0, 499)}…`])

  const network = new NetworkLog()
  const image = `data:image/png;base64,${'A'.repeat(1_000_000)}`
  const body = 'b'.repeat(64_000)
  network.sent({ requestId: '1', request: { url: image, method: 'GET' }, type: 'Image' })
  network.sent({ requestId: '2', request: { url: 'https://shop.test/save', method: 'POST', postData: body } })
  const [shownImage, sent] = network.requests
  expect(shownImage!.url.length).toBe(20_000)
  expect(network.lines('https://shop.test/', { limit: 10 }).since[0]).toBe(`r1 GET pending Image ${image.slice(0, 199)}…`)
  expect(network.details(shownImage!).split('\n')[0]).toBe(`r1 GET ${image.slice(0, 1999)}…`)
  expect(network.details(sent!).split('\n')[2]).toBe(`Sent: ${body.slice(0, 1999)}…`)
  // Small ones are kept as they are.
  network.sent({ requestId: '3', request: { url: 'data:text/plain,hi', method: 'POST', postData: 'a=1' } })
  expect(network.requests[2]).toMatchObject({ url: 'data:text/plain,hi', postData: 'a=1' })
})
