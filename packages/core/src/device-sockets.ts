// The open sockets that are someone's: which device each is, and which are this computer's own windows. It cuts a device
// off when it's signed out, its address is no longer allowed or it stops reading, and tells the windows when the paired
// devices change. Who a socket is was decided before it gets here (request-access.ts).
import type { IncomingMessage } from 'node:http'
import { WebSocket } from 'ws'
import { watchDeviceSocket, watchPhoneSocket, type PresenceClock } from './phone-presence.ts'
import { devicesReply, type RemoteAccess } from './remote-access.ts'
import { BAD_TOKEN_CLOSE_CODE, type AccessReply, type CoreMessage, type HelloMessage } from './shared.ts'

// How long a signed-out device's socket may take to answer the close before it's cut. ws would wait 30 s, and keep
// handing on what the device sends meanwhile; its messages are dropped from the sign-out on, so this only frees the
// socket, after the close frame and any last reply have gone out.
const SIGN_OUT_GRACE_MS = 1000
// The most a device's socket (a phone, or another computer) may have waiting here before it's cut: one that stops
// reading would otherwise keep every streamed word from every chat in this process. A cut device connects again and
// starts from a fresh snapshot. The snapshot was about 5 MB in a phone trial, and counts at its full size while it's
// being compressed, so this leaves it many times over; it's also the largest message the desktop app takes from a
// server at all (desktop broker.ts), so no snapshot a Mac can read is cut. This computer's own windows and the CLI
// have no cap.
export const DEVICE_WAITING_BYTES = 64 * 1024 * 1024

type Message = CoreMessage | HelloMessage | AccessReply

export function openDeviceSockets({ holdAwake, clock }: {
  /** Keeps the computer awake while a phone uses it, by the socket's key, or lets go. */
  holdAwake: (key: string, on: boolean) => void
  /** The liveness checks' clock, for tests. */
  clock?: PresenceClock
}) {
  // Sockets of signed-out devices: nothing they send is handled, and nothing more is sent to them but the reply to the
  // request that signed them out.
  const signedOut = new WeakSet<WebSocket>()
  // Device sockets, which are cut past DEVICE_WAITING_BYTES.
  const capped = new WeakSet<WebSocket>()
  // The next phone socket's keep-awake key (phone-presence.ts).
  let nextPhoneKey = 1
  // Each device's open sockets, to close when it's signed out.
  const socketsOf = new Map<string, Set<WebSocket>>()
  // The public Origin each device socket came from, to close it once that address is no longer allowed (phone access
  // turned off, kothar server unexpose).
  const originOf = new Map<WebSocket, string>()
  // This computer's own windows, which hear when the paired devices change (a phone just paired).
  const windows = new Set<WebSocket>()

  // Whether it was sent: false once the socket is closed, or cut here with the message still waiting.
  const sendAnyway = (socket: WebSocket, message: Message) => {
    if (socket.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    // terminate frees what's waiting at once; the device's page or app connects again by itself.
    if (capped.has(socket) && socket.bufferedAmount > DEVICE_WAITING_BYTES) {
      socket.terminate()
      return false
    }
    return true
  }
  const send = (socket: WebSocket, message: Message) => !signedOut.has(socket) && sendAnyway(socket, message)
  // Unheard at once, since ws hands on messages until the other side answers the close, which a client may never do; the
  // close itself after the current message's reply, so a device signing itself out still hears it.
  const cutOff = (socket: WebSocket, reason: string) => {
    signedOut.add(socket)
    queueMicrotask(() => {
      socket.close(BAD_TOKEN_CLOSE_CODE, reason)
      setTimeout(() => socket.terminate(), SIGN_OUT_GRACE_MS).unref()
    })
  }
  // The paired devices, to every window of this computer's (Settings → Paired devices lists them).
  const tellWindows = (access: RemoteAccess) => {
    if (windows.size === 0) return
    const list = devicesReply(access)
    windows.forEach((socket) => send(socket, list))
  }

  return {
    /** Sends a message, unless the socket's device has been signed out. Whether it was sent. */
    send,
    /** Sends a reply even to a device just signed out: the one to the request that did it. */
    sendAnyway,
    /** Whether what this socket sends is to be dropped. */
    isSignedOut: (socket: WebSocket) => signedOut.has(socket),
    /** Follows sign-outs and address changes from here on; gives `access` back. */
    watch(access: RemoteAccess) {
      access.onRevoke((deviceId) => {
        const sockets = socketsOf.get(deviceId)
        socketsOf.delete(deviceId)
        sockets?.forEach((socket) => cutOff(socket, 'Signed out'))
      })
      access.onChange(() => {
        for (const [socket, origin] of originOf) if (!access.isPublicOrigin(origin)) cutOff(socket, 'This computer isn’t letting devices in')
        tellWindows(access)
      })
      return access
    },
    /** A device's socket: says hello, and cuts it once it stops answering (phone-presence.ts). */
    addDevice(socket: WebSocket, deviceId: string, request: IncomingMessage, access: RemoteAccess) {
      const sockets = socketsOf.get(deviceId) ?? new Set()
      socketsOf.set(deviceId, sockets.add(socket))
      capped.add(socket)
      // The bytes sent on it so far.
      const written = () => request.socket.bytesWritten ?? 0
      const { origin } = request.headers
      if (origin && access.isPublicOrigin(origin)) {
        originOf.set(socket, origin)
        // A phone also keeps the computer awake while it's in use.
        const key = String(nextPhoneKey++)
        watchPhoneSocket(socket, (on) => holdAwake(key, on), clock, written)
      } else watchDeviceSocket(socket, written, clock)
      socket.on('close', () => {
        sockets.delete(socket)
        originOf.delete(socket)
      })
      send(socket, access.hello())
      // Its "last seen" is now.
      tellWindows(access)
    },
    addWindow(socket: WebSocket) {
      windows.add(socket)
      socket.on('close', () => windows.delete(socket))
    },
  }
}
