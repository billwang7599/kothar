// Types for agent.js, which runs untyped in Chrome, for the tests that run it with a fake chrome.
export declare const PROTOCOL: number
export declare const GROUP_TITLE: string
export declare const NATIVE_HOST: string
export declare const FORWARDED: Set<string>
export declare const WATCHABLE: Set<string>
export declare const TRIM_PARAM: string
export declare const RECONNECT_ALARM: string
export declare function keepAlarm(chrome: any): Promise<void>
export declare function trimTree<T>(result: T): T
export declare function parseCode(code: unknown): { port: number; token: string } | undefined
export declare function errorText(error: unknown): string
export type Agent = {
  call(method: string, params: Record<string, unknown>): Promise<any>
  connect(): Promise<void>
  pair(code: string): Promise<void>
  unpair(): Promise<void>
  events: {
    onTabCreated(tab: any): void
    onTabUpdated(tabId: number, change: any, tab?: any): void
    onTabActivated(active: { tabId: number; windowId: number }): void
    onGroupUpdated(group: { id: number; title?: string; collapsed: boolean; windowId: number }): void
    onTabMoved(): void
    onTabRemoved(tabId: number, closing?: { isWindowClosing: boolean }): void
    onGroupRemoved(group: any): void
    onDebuggerEvent(source: { tabId?: number; sessionId?: string }, method: string, params?: unknown): void
    onDebuggerDetach(source: { tabId?: number }, reason: string): void
  }
  readonly status: string
}
export declare function createAgent(options: {
  chrome: any
  WebSocket: any
  setTimer?: (run: () => void, ms: number) => unknown
  now?: () => number
}): Agent
