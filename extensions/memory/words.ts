// "1 message", "2 messages", "1,200 messages": a count and its noun, for the Memory panels and status line.
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
