// The wire protocol's messages and validator: samples round-trip through a line, malformed ones are refused with the
// right code, and method params and hellos are checked.
import { describe, expect, it } from 'vitest'
import {
  encodeMessage,
  EXTENSION_METHODS,
  EXTENSION_USE_IDS,
  type HelloParams,
  type HelloResult,
  hostWireMethods,
  isNotification,
  isRequest,
  isResponse,
  MAX_LINE_LENGTH,
  paramsOf,
  parseLine,
  PROTOCOL_METHODS,
  PROTOCOL_VERSION,
  ProtocolError,
  RPC_ERRORS,
  type RpcMessage,
  validateHello,
  validateMessage,
  validateParams,
} from './protocol.ts'

const hello: HelloParams = {
  protocol: PROTOCOL_VERSION,
  manifest: { id: 'weather', version: '1.2.0', api: 1, uses: ['tools', 'network'], background: false },
  extension: {
    id: 'weather',
    name: 'Weather',
    description: 'Forecasts for agents.',
    enabledByDefault: false,
    tools: [{ name: 'forecast', description: 'A forecast', inputSchema: { type: 'object' }, offered: true, run: true }],
    onStart: true,
  },
  runtime: { name: 'node', version: '26.1.0' },
}

const helloResult: HelloResult = {
  protocol: PROTOCOL_VERSION,
  granted: ['tools', 'network'],
  values: { units: 'metric' },
  storageDir: '/garage/extensions/weather',
  now: '2026-12-19T10:00:00.000Z',
  debug: false,
}

// One of each kind of message the protocol sends, both ways.
const samples: RpcMessage[] = [
  { jsonrpc: '2.0', id: 1, method: PROTOCOL_METHODS.hello, params: hello },
  { jsonrpc: '2.0', id: 1, result: helloResult },
  { jsonrpc: '2.0', id: 'c-7', method: 'extension.tools.run', params: { item: 'forecast', input: { city: 'Oslo' }, call: { caller: { id: 'a', name: 'A', engine: 'fake' }, values: {} } } },
  { jsonrpc: '2.0', id: 'c-7', result: { text: 'Snow, −4 °C' } },
  { jsonrpc: '2.0', id: 2, method: 'host.send', params: { chatId: 'a', text: 'Line\u2028separator and\nnewline' } },
  { jsonrpc: '2.0', id: 2, error: { code: RPC_ERRORS.PermissionDenied, message: 'Weather needs an update', data: { method: 'host.send', use: 'sendMessages' } } },
  { jsonrpc: '2.0', id: 3, method: 'extension.panels.render', params: { item: 'main', chat: { id: 'a' }, context: { values: {} } } },
  { jsonrpc: '2.0', id: 3, result: { type: 'stack', children: [{ type: 'text', text: 'Hi' }] } },
  { jsonrpc: '2.0', method: PROTOCOL_METHODS.cancel, params: { id: 'c-7' } },
  { jsonrpc: '2.0', id: 'c-7', error: { code: RPC_ERRORS.Cancelled, message: 'Cancelled' } },
  { jsonrpc: '2.0', method: PROTOCOL_METHODS.progress, params: { id: 4, value: 'npm: added 12 packages' } },
  { jsonrpc: '2.0', method: 'host.refresh', params: {} },
  { jsonrpc: '2.0', id: null, error: { code: RPC_ERRORS.ParseError, message: 'Not JSON' } },
  { jsonrpc: '2.0', id: 5, method: PROTOCOL_METHODS.shutdown },
  { jsonrpc: '2.0', id: 5, result: null },
]

describe('encodeMessage and parseLine', () => {
  it('round-trips every sample through one line', () => {
    for (const message of samples) {
      const line = encodeMessage(message)
      expect(line.endsWith('\n')).toBe(true)
      const body = line.slice(0, -1)
      // One line to any reader: no raw newline or line/paragraph separator inside.
      expect(body).not.toMatch(/[\n\r\u2028\u2029]/)
      expect(parseLine(body)).toEqual(message)
    }
  })

  it('tells requests, notifications and responses apart', () => {
    const kinds = samples.map((m) => (isRequest(m) ? 'request' : isNotification(m) ? 'notification' : isResponse(m) ? 'response' : '?'))
    expect(kinds.filter((k) => k === '?')).toEqual([])
    expect(kinds.slice(0, 4)).toEqual(['request', 'response', 'request', 'response'])
    expect(kinds[8]).toBe('notification')
  })

  it('refuses a line that is not JSON, or too long, as a ParseError', () => {
    const code = (line: string) => {
      try {
        parseLine(line)
      } catch (error) {
        return error instanceof ProtocolError ? error.code : 'other'
      }
      return 'accepted'
    }
    expect(code('{"jsonrpc":"2.0",')).toBe(RPC_ERRORS.ParseError)
    expect(code('')).toBe(RPC_ERRORS.ParseError)
    expect(code(`"${'x'.repeat(MAX_LINE_LENGTH)}"`)).toBe(RPC_ERRORS.ParseError)
  })
})

describe('validateMessage', () => {
  const refused: [string, unknown][] = [
    ['a batch', [{ jsonrpc: '2.0', id: 1, method: 'host.chats' }]],
    ['not an object', 'host.chats'],
    ['null', null],
    ['no jsonrpc', { id: 1, method: 'host.chats' }],
    ['jsonrpc 1.0', { jsonrpc: '1.0', id: 1, method: 'host.chats' }],
    ['an unknown member', { jsonrpc: '2.0', id: 1, method: 'host.chats', extra: true }],
    ['an empty method', { jsonrpc: '2.0', id: 1, method: '' }],
    ['a method that is not a string', { jsonrpc: '2.0', id: 1, method: 7 }],
    ['positional params', { jsonrpc: '2.0', id: 1, method: 'host.send', params: ['a', 'hi'] }],
    ['null params', { jsonrpc: '2.0', id: 1, method: 'host.chats', params: null }],
    ['a fractional id', { jsonrpc: '2.0', id: 1.5, method: 'host.chats' }],
    ['an empty string id', { jsonrpc: '2.0', id: '', method: 'host.chats' }],
    ['a null request id', { jsonrpc: '2.0', id: null, method: 'host.chats' }],
    ['a request with a result', { jsonrpc: '2.0', id: 1, method: 'host.chats', result: [] }],
    ['a response with both', { jsonrpc: '2.0', id: 1, result: 1, error: { code: 1, message: 'x' } }],
    ['a response with neither', { jsonrpc: '2.0', id: 1 }],
    ['a response with params', { jsonrpc: '2.0', id: 1, result: 1, params: {} }],
    ['a success without an id', { jsonrpc: '2.0', result: 1 }],
    ['a success with a null id', { jsonrpc: '2.0', id: null, result: 1 }],
    ['an error that is a string', { jsonrpc: '2.0', id: 1, error: 'boom' }],
    ['an error code that is not an integer', { jsonrpc: '2.0', id: 1, error: { code: '-32000', message: 'x' } }],
    ['an error without a message', { jsonrpc: '2.0', id: 1, error: { code: -32000 } }],
    ['an error with an unknown member', { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'x', stack: '' } }],
  ]

  for (const [what, value] of refused) {
    it(`refuses ${what} as an InvalidRequest`, () => {
      expect(() => validateMessage(value)).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidRequest }))
    })
  }

  it('keeps the code and data of a ProtocolError in its RPC form', () => {
    const error = new ProtocolError(RPC_ERRORS.PermissionDenied, 'No', { method: 'host.send', use: 'sendMessages' })
    expect(error.toRpc()).toEqual({ code: -32001, message: 'No', data: { method: 'host.send', use: 'sendMessages' } })
    expect(new ProtocolError(RPC_ERRORS.Failed, 'Gone').toRpc()).toEqual({ code: -32000, message: 'Gone' })
  })
})

describe('validateParams', () => {
  const check = (method: string, params?: Record<string, unknown>) => () => validateParams({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })

  it('takes a host call with its named params, or fewer (optional arguments)', () => {
    expect(check('host.send', { chatId: 'a', text: 'hi' })).not.toThrow()
    expect(check('host.read', { chatId: 'a' })).not.toThrow()
    expect(check('host.chats')).not.toThrow()
    expect(check('host.run', { command: 'ls', args: [], stdout: true })).not.toThrow()
  })

  it('takes grouped host members by their own method', () => {
    expect(check('host.storage.write', { name: 'a.json', text: '{}' })).not.toThrow()
    expect(check('host.chatStorage.write', { chatId: 'a', name: 'a.json', text: '{}', options: { later: true } })).not.toThrow()
    expect(check('host.chatStorage.read', { chatId: 'a', name: 'a.json' })).not.toThrow()
    expect(check('host.chatStorage.dir', { chatId: 'a' })).not.toThrow()
    expect(check('host.everyChatStorage')).not.toThrow()
    expect(check('host.time.ago', { at: '2026-12-19T10:00:00Z' })).not.toThrow()
    expect(paramsOf('host.chatStorage.append')).toEqual(['chatId', 'name', 'text'])
  })

  it('takes hooks and callbacks, with item for things in arrays and without what the runner supplies', () => {
    expect(paramsOf('extension.onTurnCompleted')).toEqual(['turn', 'context'])
    expect(paramsOf('extension.tools.run')).toEqual(['item', 'input', 'call'])
    expect(paramsOf('extension.setup.install')).toEqual(['values', 'context'])
    expect(paramsOf('extension.upgrades.run')).toEqual(['item', 'where', 'context'])
    expect(check('extension.panels.onAction', { item: 'main', action: { name: 'open' }, chat: {}, context: { values: {} } })).not.toThrow()
  })

  it('refuses a method it does not define as MethodNotFound', () => {
    for (const method of ['host.nope', 'host.home', 'host.send.extra', 'host.storage.dir', 'host.time.nope', 'extension.nope', 'elsewhere.send', 'host'])
      expect(check(method), method).toThrow(expect.objectContaining({ code: RPC_ERRORS.MethodNotFound }))
  })

  it('refuses a param the method does not name as InvalidParams', () => {
    expect(check('host.send', { chatId: 'a', text: 'hi', as: 'user' })).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidParams }))
    expect(check('host.send', { stdout: true })).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidParams }))
    expect(check('extension.setup.install', { run: true })).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidParams }))
  })

  it('lists every host wire method with a use or null, and no hook among them', () => {
    const methods = hostWireMethods()
    expect(methods.get('host.send')).toBe('sendMessages')
    expect(methods.get('host.storage.read')).toBe(null)
    expect(methods.get('host.chatStorage.dir')).toBe('chatFiles')
    expect(methods.get(PROTOCOL_METHODS.processStop)).toBe('run')
    expect(methods.has('host.home')).toBe(false)
    for (const [method, use] of methods) if (use !== null) expect(EXTENSION_USE_IDS, method).toContain(use)
    for (const method of Object.keys(EXTENSION_METHODS)) expect(methods.has(method)).toBe(false)
  })
})

describe('validateHello', () => {
  const with_ = (change: (h: Record<string, any>) => void) => {
    const copy = structuredClone(hello) as Record<string, any>
    change(copy)
    return () => validateHello(copy)
  }

  it('takes a good hello as it is', () => {
    expect(validateHello(structuredClone(hello))).toEqual(hello)
    expect(with_((h) => delete h.runtime)).not.toThrow()
    expect(with_((h) => delete h.manifest.background)).not.toThrow()
  })

  it('refuses a protocol or api it does not speak as ProtocolMismatch, saying what it does', () => {
    expect(with_((h) => (h.protocol = 2))).toThrow(expect.objectContaining({ code: RPC_ERRORS.ProtocolMismatch, data: { supported: [1] } }))
    expect(with_((h) => (h.manifest.api = 2))).toThrow(expect.objectContaining({ code: RPC_ERRORS.ProtocolMismatch }))
  })

  const refused: [string, (h: Record<string, any>) => void][] = [
    ['no manifest', (h) => delete h.manifest],
    ['an id with capitals', (h) => (h.manifest.id = h.extension.id = 'Weather')],
    ['an id with a slash', (h) => (h.manifest.id = h.extension.id = '../weather')],
    ['no version', (h) => (h.manifest.version = '')],
    ['uses that are not a list', (h) => (h.manifest.uses = 'tools')],
    ['an unknown use', (h) => h.manifest.uses.push('everything')],
    ['a use listed twice', (h) => h.manifest.uses.push('tools')],
    ['a background that is not a boolean', (h) => (h.manifest.background = 'yes')],
    ['no extension', (h) => delete h.extension],
    ['an extension with another id', (h) => (h.extension.id = 'other')],
    ['an extension without a name', (h) => delete h.extension.name],
    ['an extension without enabledByDefault', (h) => delete h.extension.enabledByDefault],
    ['a runtime without a name', (h) => (h.runtime = { version: '1' })],
    ['a runtime version that is a number', (h) => (h.runtime.version = 26)],
  ]
  for (const [what, change] of refused) {
    it(`refuses ${what} as InvalidParams`, () => {
      expect(with_(change)).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidParams }))
    })
  }

  it('refuses params that are not an object', () => {
    expect(() => validateHello(null)).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidParams }))
    expect(() => validateHello([hello])).toThrow(expect.objectContaining({ code: RPC_ERRORS.InvalidParams }))
  })
})
