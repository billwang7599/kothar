// How much text Kothar takes from a program in one piece: everything a command prints (machine.ts run), or one line an
// engine hasn't finished (adapters/jsonl.ts). Without a limit, a program that never stops printing fills Kothar's
// memory; past JavaScript's longest string (about 537 million characters) adding to it throws, and what came before
// would pass for the whole answer.
//
// Far above anything real, so only a runaway program meets it: Kothar's own repo prints 53 million characters for its
// whole history as patches and 7.6 million for its biggest commit, and the biggest picture an engine's tool may hand
// over is 35 million (tool-images.ts MAX_TOOL_IMAGE_CHARS). Half of JavaScript's longest string, so a chunk more, or a
// copy with a few words added, still fits.
export const MAX_OUTPUT_CHARS = 256 * 1024 * 1024

export const tooMuchOutput = (command: string) => `${command} printed more than 256 MB, so Kothar stopped it.`
export const TOO_LONG_LINE = 'The engine sent a single message of more than 256 MB, so Kothar stopped it.'
