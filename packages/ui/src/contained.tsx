import { Component, type ReactNode } from 'react'
import { LateFailed } from './late-failed.tsx'

type Props = {
  children?: ReactNode
  /** What shows in its place when drawing it threw, in plain words (the error itself goes to the console); by default
   * that this part of Kothar didn't load. */
  text?: string
  /** A dialog's: it shows as a small sheet while the dialog is open (Close, or Esc, closes the dialog), else nothing. */
  sheet?: { open: boolean; close?: () => void }
}

/**
 * A part of the window that fails on its own: if drawing it throws (a saved message of an unexpected shape, a card, a
 * dialog), only it is replaced, by `text` with Try again in late-failed.tsx's look, and the rest of the window keeps
 * working. Without it React takes down the whole window, sidebar and message box included, and since the last chat
 * reopens at launch, one bad message would blank every start. React logs what it catches to the console. A new `key`
 * (another chat) starts it afresh. A class, as React catches drawing errors only in one.
 */
export class Contained extends Component<Props, { failed?: boolean }> {
  state: { failed?: boolean } = {}
  static getDerivedStateFromError = () => ({ failed: true })
  render() {
    const { children, text, sheet } = this.props
    if (!this.state.failed) return children
    const retry = () => this.setState({ failed: false })
    if (sheet && !sheet.open) return null
    // A closed sheet starts afresh: the dialog draws again (closed, so with nothing in it) and opens anew next time.
    const close = sheet?.close && (() => (retry(), sheet.close!()))
    return <LateFailed sheet={!!sheet} trying={false} retry={retry} close={close} text={text} />
  }
}
