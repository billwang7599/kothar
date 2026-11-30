import type { ClientMessage, CoreMessage, ToolFramePage } from '@kothar/core/shared'

type Send = (message: ClientMessage) => void
type Reply = Omit<Extract<CoreMessage, { type: 'toolFrame.reply' }>, 'type' | 'requestId'>

// Pages asked for and loaded, by chat and frame id: a page never changes once made.
const pages = new Map<string, Promise<ToolFramePage>>()
const loading = new Map<string, { resolve: (page: ToolFramePage) => void; reject: (error: Error) => void }>()
const replies = new Map<string, (reply: Reply) => void>()
let next = 0

const keyOf = (chatId: string, frame: string) => `${chatId}/${frame}`

/** A tool call's page, asked of the core once per window. */
export function loadToolFrame(send: Send, chatId: string, frame: string): Promise<ToolFramePage> {
  const key = keyOf(chatId, frame)
  let page = pages.get(key)
  if (!page) {
    page = new Promise<ToolFramePage>((resolve, reject) => loading.set(key, { resolve, reject }))
    pages.set(key, page)
    send({ type: 'toolFrame.get', chatId, frame })
  }
  return page
}

/** A request a page made (tools/call, resources/read), answered by the extension that made the page. */
export function askToolFrame(send: Send, chatId: string, frame: string, method: string, params: unknown, approved = false): Promise<Reply> {
  const requestId = `frame-${Date.now().toString(36)}-${next++}`
  return new Promise<Reply>((resolve) => {
    replies.set(requestId, resolve)
    send({ type: 'toolFrame.request', chatId, frame, requestId, method, params, approved })
  })
}

/** The core's answer to either, routed to whoever asked. */
export function toolFrameReplied(message: Extract<CoreMessage, { type: 'toolFrame' | 'toolFrame.reply' }>) {
  if (message.type === 'toolFrame.reply') {
    const { type: _, requestId, ...reply } = message
    replies.get(requestId)?.(reply)
    replies.delete(requestId)
    return
  }
  const key = keyOf(message.chatId, message.frame)
  const waiting = loading.get(key)
  loading.delete(key)
  if (message.page) return waiting?.resolve(message.page)
  pages.delete(key)
  waiting?.reject(new Error(message.error ?? 'The page is missing'))
}

/** Forgets every request still waiting: the connection dropped, so no answer will come. */
export function dropToolFrameRequests() {
  for (const reply of replies.values()) reply({ error: 'Not connected' })
  replies.clear()
  for (const [key, waiting] of loading) {
    pages.delete(key)
    waiting.reject(new Error('Not connected'))
  }
  loading.clear()
}
