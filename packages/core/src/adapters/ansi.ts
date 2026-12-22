// Terminal escape codes in an engine's output: OSC sequences (such as hyperlinks) ended by BEL, and CSI codes such as
// colours. Shared by the adapters that strip them from login and error text. OpenCode keeps its own, narrower pattern.
// oxlint-disable-next-line no-control-regex -- strips terminal escape codes on purpose
export const ANSI = /\x1b\][^\x07]*\x07|\x1b\[[0-9;]*[A-Za-z]/g
