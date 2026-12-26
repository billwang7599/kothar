// A tiny MCP server over stdio for tests: newline-delimited JSON-RPC, no SDK. Tools:
// - echo { text }: returns the text, and FAKE_TOKEN from its environment if set, so a test can see a secret arrive.
// - picture: a text block and an image block.
// - fail: a tool error (isError).
// - crash: exits at once, as a server that dies mid-call.
// - add_tool: adds a tool named "added" and sends notifications/tools/list_changed.
// FAKE_APPS=1 adds an MCP App: chart { city } (results show ui://fake/chart, read-only) and refresh, which only its
// page may call (visibility ["app"]); FAKE_INIT, if set, gets each initialize request's capabilities.
// FAKE_TOOLS (a number) adds that many more tools named many_<n>, for the token-cost warning.
// Each start appends a line to FAKE_STARTS, if set, so a test can count starts: "start" and its process id.
// FAKE_HOLD, if set, is a file whose presence holds the answer to initialize back, so a test can catch it starting.
// FAKE_WAIT, if set, is a file, and adds the tool wait: it's never answered until it's cancelled (and then too late), and
// the file gets a line for each call of it ("called") and each notifications/cancelled about one ("cancelled").
import { appendFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'

if (process.env.FAKE_STARTS) appendFileSync(process.env.FAKE_STARTS, `start ${process.pid}\n`)

const tools = [
  {
    name: 'echo',
    description: 'Echo the text back',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    annotations: { readOnlyHint: true },
  },
  { name: 'picture', description: 'A picture', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } },
  { name: 'crash', description: 'Exits', inputSchema: { type: 'object', properties: {} } },
  { name: 'add_tool', description: 'Adds a tool', inputSchema: { type: 'object', properties: {} } },
]
if (process.env.FAKE_WAIT) tools.push({ name: 'wait', description: 'Waits', inputSchema: { type: 'object', properties: {} } })
const PAGE = '<!doctype html><html><body><h1>Forecast</h1><script>parent.postMessage({jsonrpc:"2.0",id:1,method:"ui/initialize",params:{}},"*")</script></body></html>'
if (process.env.FAKE_APPS) {
  tools.push(
    {
      name: 'chart',
      description: 'A forecast chart',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
      annotations: { readOnlyHint: true, title: 'Forecast' },
      _meta: { ui: { resourceUri: 'ui://fake/chart' } },
    },
    { name: 'refresh', description: 'Fresh numbers', inputSchema: { type: 'object', properties: {} }, _meta: { ui: { resourceUri: 'ui://fake/chart', visibility: ['app'] } } },
  )
}
for (let i = 0; i < Number(process.env.FAKE_TOOLS ?? 0); i++) {
  tools.push({ name: `many_${i}`, description: `Tool ${i}`, inputSchema: { type: 'object', properties: {} } })
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const text = (value) => ({ content: [{ type: 'text', text: value }] })

const results = {
  initialize: (params) => (process.env.FAKE_INIT && appendFileSync(process.env.FAKE_INIT, `${JSON.stringify(params?.capabilities ?? {})}\n`), {
    protocolVersion: params?.protocolVersion ?? '2025-06-18',
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: 'fake', version: '1.0.0' },
  }),
  ping: () => ({}),
  'tools/list': () => ({ tools }),
  'resources/read': ({ uri }) => {
    if (uri !== 'ui://fake/chart') throw Object.assign(new Error(`No resource ${uri}`), { code: -32002 })
    return {
      contents: [
        { uri, mimeType: 'text/html;profile=mcp-app', text: PAGE, _meta: { ui: { csp: { connectDomains: ['https://api.example.com'] }, prefersBorder: false } } },
      ],
    }
  },
  'tools/call': ({ name, arguments: args = {} }) => {
    if (name === 'echo') return text(`${args.text}${process.env.FAKE_TOKEN ? ` token=${process.env.FAKE_TOKEN}` : ''}`)
    if (name === 'picture') return { content: [{ type: 'text', text: 'see' }, { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }] }
    if (name === 'chart') return { content: [{ type: 'text', text: `Sunny in ${args.city}` }], structuredContent: { city: args.city, high: 21 } }
    if (name === 'refresh') return { content: [{ type: 'text', text: 'refreshed' }], structuredContent: { high: 22 } }
    if (name === 'fail') return { ...text('It broke'), isError: true }
    if (name === 'crash') process.exit(3)
    if (name === 'add_tool') {
      if (!tools.some((tool) => tool.name === 'added')) {
        tools.push({ name: 'added', description: 'Added later', inputSchema: { type: 'object', properties: {} } })
      }
      setTimeout(() => send({ method: 'notifications/tools/list_changed' }), 5)
      return text('added')
    }
    if (tools.some((tool) => tool.name === name)) return text(name)
    throw Object.assign(new Error(`No tool ${name}`), { code: -32602 })
  },
}

// Calls of wait not cancelled yet, by id.
const waiting = new Set()

createInterface({ input: process.stdin }).on('line', (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.method === 'notifications/cancelled' && waiting.delete(message.params.requestId)) {
    appendFileSync(process.env.FAKE_WAIT, 'cancelled\n')
    return send({ id: message.params.requestId, result: text('too late') })
  }
  if (message.id === undefined) return
  if (message.method === 'tools/call' && message.params.name === 'wait' && process.env.FAKE_WAIT) {
    waiting.add(message.id)
    return appendFileSync(process.env.FAKE_WAIT, 'called\n')
  }
  if (message.method === 'initialize' && process.env.FAKE_HOLD && existsSync(process.env.FAKE_HOLD)) return
  const run = results[message.method]
  if (!run) return send({ id: message.id, error: { code: -32601, message: `No method ${message.method}` } })
  try {
    send({ id: message.id, result: run(message.params) })
  } catch (error) {
    send({ id: message.id, error: { code: error.code ?? -32603, message: error.message } })
  }
})
