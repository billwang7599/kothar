// What window.kothar.servers (the desktop's preload, packages/desktop/src/computers.ts) answers. Never a device token.

export type Computer = { id: string; name: string; kind: 'tailscale' | 'ssh'; address: string; deviceId: string; addedAt: number }
export type Connection = 'here' | 'connecting' | 'connected' | 'reconnecting' | 'failed'
export type ComputerProblem = { kind: string; message: string }
export type ServersState = { computers: Computer[]; current: string | null; connection: Connection; error?: ComputerProblem }
export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: ComputerProblem }

export type AddInput =
  | { kind: 'tailscale'; address: string; code: string; name?: string }
  | { kind: 'ssh'; host: string; port?: number | string; name?: string }

export type ServersBridge = {
  list(): Promise<{ computers: Computer[]; current: string | null }>
  status(): Promise<{ current: string | null; connection: Connection; error?: ComputerProblem }>
  add(input: AddInput): Promise<Result<{ computer: Computer }>>
  rename(id: string, name: string): Promise<Result<{ computer: Computer }>>
  remove(id: string): Promise<Result>
  connect(id: string | null): Promise<Result>
  disconnect(): Promise<Result>
  onChange(listener: (state: unknown) => void): () => void
}
