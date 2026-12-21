// A minimal MCP client over stdio (newline-delimited JSON-RPC), just enough to call another tool's MCP server the way
// an engine would: initialize, tools/list, tools/call. No SDK, so the client's own cost is a JSON parse per message.
import { spawn, type ChildProcess } from 'node:child_process'

export type McpContent = { type: string; text?: string; data?: string; mimeType?: string }
export type McpResult = { content?: McpContent[]; isError?: boolean; [key: string]: unknown }

export class McpClient {
  private next = 1
  private waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  private buffer = ''
  stderr = ''
  readonly child: ChildProcess

  constructor(command: string, args: string[], env: Record<string, string | undefined> = {}) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } })
    this.child.stdout!.setEncoding('utf8')
    this.child.stdout!.on('data', (chunk: string) => {
      this.buffer += chunk
      let at: number
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at).trim()
        this.buffer = this.buffer.slice(at + 1)
        if (!line) continue
        let message: any
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (message.id !== undefined && this.waiting.has(message.id)) {
          const { resolve, reject } = this.waiting.get(message.id)!
          this.waiting.delete(message.id)
          if (message.error) reject(new Error(`${message.error.message ?? JSON.stringify(message.error)}`))
          else resolve(message.result)
        } else if (message.id !== undefined && message.method) {
          // A request from the server (roots/list, sampling): answer empty so it never waits on us.
          this.write({ jsonrpc: '2.0', id: message.id, result: message.method === 'roots/list' ? { roots: [] } : {} })
        }
      }
    })
    this.child.stderr!.on('data', (chunk) => {
      this.stderr = (this.stderr + String(chunk)).slice(-20_000)
    })
    this.child.on('exit', (code) => {
      for (const { reject } of this.waiting.values()) reject(new Error(`server exited (${code}): ${this.stderr.slice(-2000)}`))
      this.waiting.clear()
    })
  }

  private write(message: object) {
    this.child.stdin!.write(`${JSON.stringify(message)}\n`)
  }

  request<T = any>(method: string, params: object = {}, timeoutMs = 60_000): Promise<T> {
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error(`${method} timed out after ${timeoutMs} ms`))
      }, timeoutMs)
      this.waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  async initialize() {
    const result = await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kothar-browser-bench', version: '1' } })
    this.write({ jsonrpc: '2.0', method: 'notifications/initialized' })
    return result
  }

  async tools(): Promise<{ name: string; description?: string; inputSchema?: any }[]> {
    return (await this.request('tools/list')).tools
  }

  async call(name: string, args: object = {}, timeoutMs = 60_000): Promise<McpResult> {
    const result = await this.request<McpResult>('tools/call', { name, arguments: args }, timeoutMs)
    if (result.isError) throw new Error(`${name}: ${textOf(result).slice(0, 500)}`)
    return result
  }

  async close() {
    if (this.child.exitCode !== null) return
    const exited = new Promise((resolve) => this.child.once('exit', resolve))
    this.child.stdin!.end()
    const timer = setTimeout(() => this.child.kill('SIGTERM'), 2000)
    const hard = setTimeout(() => this.child.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(timer)
    clearTimeout(hard)
  }
}

/** The text parts of a tool result, joined. */
export const textOf = (result: McpResult) => (result.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
