// What Learned tells the models it calls (the notice pass, the check of a learned rule, Tidy) and the agents with its
// learn tool.

// What belongs in Learned, shared by the background pass and the learn tool. Learned is sent to every session, so it stays
// small: memory (summaries and zoom) already keeps everything else and finds it when the topic comes up.
export const LEARNED_RULE = [
  'Learn: standing rules, preferences and corrections about how the agent should work ("always…", "never…", "from now',
  'on…", "I prefer…"), plus the little lasting context needed in almost every session (what the project is, the',
  "user's role, the stack). Don't learn events, purchases, plans, dates, one-time personal details, task details, status,",
  'what was done, anything only needed when its topic comes up, or secrets: memory keeps those, and zoom finds them.',
  "Test: would a session that doesn't know this get something wrong, even though the user never mentions it? If not,",
  "don't learn it. Learn \"Never merge PRs\" and \"The project is a TypeScript desktop app\"; not \"Started a Spotify",
  'Family plan, billed on the 3rd".',
].join(' ')

// The kinds of thing the background pass notices (Settings → Memory → Notice rules), each with the words it adds
// to the pass's instructions when only some are ticked.
export const NOTICE_KINDS = {
  noticeRules: 'standing rules and preferences about how the agent should work ("always…", "never…", "I prefer…")',
  noticeCorrections: 'corrections the user makes to how the agent worked, as the rule they imply',
  noticeFacts: "the little core context every session needs about the user or the project (their role, what it is, its stack)",
} as const
export type NoticeKind = keyof typeof NOTICE_KINDS
export const NOTICE_KIND_KEYS = Object.keys(NOTICE_KINDS) as NoticeKind[]

/**
 * The background pass's instructions: the rule for what counts (the user's edit of it, else LEARNED_RULE), then, when only
 * some kinds are ticked, which ones, then the reply's format, which the user can't change, so an edit never breaks it.
 */
export function extractInstructions(rule: string = LEARNED_RULE, kinds: readonly NoticeKind[] = NOTICE_KIND_KEYS): string {
  const only = kinds.length && kinds.length < NOTICE_KIND_KEYS.length
  return [
    'You keep a short list of what an AI coding agent must remember from its chat with a user in every session, because',
    'older messages get summarized away.',
    rule.trim() || LEARNED_RULE,
    ...(only ? ['', `Add only these kinds of line: ${kinds.map((kind) => NOTICE_KINDS[kind]).join('; ')}. Add nothing else, even if the rule above would.`] : []),
    ...EXTRACT_FORMAT,
  ].join('\n')
}

const EXTRACT_FORMAT = [
  '',
  'You get the current list (numbered, each with the ids of the messages it came from), lines the user deleted (never',
  'add these back, nor anything that says the same), and the new messages. Reply with JSON only:',
  '{"lines":[{"text":"…","from":[ids],"topic":"…"}],"removed":[numbers of current lines]}',
  '- lines is the whole updated list: every current line you keep (same text and from), then new ones.',
  "- Give each new line a topic: one of the current list's topics (the [heading] before a line) if one fits, else a",
  '  new short one, such as "Design" or "PRs & git". Keep the topics few.',
  '- When a new message revokes or changes a current line, put its number in removed and, if changed, add the new',
  '  rule as a new line. Newer wins: "actually, do merge it" replaces "never merge".',
  "- A new line's from is the id of the message it came from. Write each line as one short sentence, under 200",
  "  characters, in the user's terms.",
  '- Nothing new: return the current list unchanged.',
  '- Inside a text, escape every double quote as \\" (or quote code with single quotes), so the reply stays valid JSON.',
]

// The user's instructions in a check's prompt, after everything else.
export const instructionsBlock = (global: string) => `<instructions>\n${global}\n</instructions>`

// The check a rule the agent learns gets: against the rules of its topic only, so the call stays small and reliable.
export const MERGE_INSTRUCTIONS = [
  'An AI coding agent keeps a list of standing rules and facts, grouped by topic. It just noted a new one. Decide',
  "the new rule's topic, then compare it only with the listed rules: which of them does it repeat, change, or replace?",
  'A rule it merely sits beside (same topic, different point) is not one of them. Newer wins.',
  'Reply with JSON only: {"topic":"…","same":[numbers of listed rules]}',
  '- topic: one of the topics given, if one fits; else a new short one (at most 3 words). Keep the topics few.',
  '- same: [] when it says something new.',
].join('\n')

// The same check with the user's own instructions given too: a rule they already say isn't kept.
export const MERGE_GLOBAL_INSTRUCTIONS = [
  ...MERGE_INSTRUCTIONS.split('\n').slice(0, -3),
  "The user's own instructions are given too, in <instructions>. If they already say the new rule (in any words), it",
  'is covered. A rule that only touches the same subject, or says more than they do, is not covered.',
  'Reply with JSON only: {"topic":"…","same":[numbers of listed rules],"covered":true or false}',
  ...MERGE_INSTRUCTIONS.split('\n').slice(-2),
].join('\n')

/** The merge check's instructions: with the user's instructions given (global) or not, as before. */
export const mergeInstructions = (global: boolean) => (global ? MERGE_GLOBAL_INSTRUCTIONS : MERGE_INSTRUCTIONS)

// Tidy (the user starts it in the Memory tab): one call per topic, never the whole list at once.
export const TIDY_INSTRUCTIONS = [
  'An AI coding agent keeps a list of standing rules and facts. Here is one topic of it. Merge lines that say the same',
  'thing, or where a later one changes an earlier one (newer wins), into one short line each. Never drop a rule or a',
  "fact, and never merge lines that make different points. Each line's from must list every message id of the lines",
  'merged into it. Keep wording that needs no merging exactly as it is.',
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids]}]}',
].join('\n')

// What Tidy's calls are told on top when the user's own instructions are given: lines those already say (or
// contradict) are named, with a short reason, and left out of lines. The user sees them before anything changes.
const TIDY_GLOBAL = [
  "The user's own instructions are given too, in <instructions>. They win. Name in covered every line they already",
  'say (in any words), and every line that contradicts them (conflict: true), each with a short reason (under 12',
  'words), and leave those lines out of lines. A line that only touches the same subject, or says more, stays.',
  'Reply with JSON only: {"lines":[…as above],"covered":[{"text":"the line as given","why":"…","conflict":false}]}',
]
/** A Tidy call's instructions, with the user's instructions given (global) or not, as before. */
export const tidyInstructions = (system: string, global: boolean) => (global ? `${system}\n${TIDY_GLOBAL.join('\n')}` : system)

// Tidy's first call when some lines have no topic yet: sorts them into topics (and merges their repeats).
export const SORT_INSTRUCTIONS = [
  'An AI coding agent keeps a list of standing rules and facts, grouped by topic. These lines have no topic yet. Give',
  'each a topic: one of the topics given if one fits, else a new short one (at most 3 words), such as "Talking to the',
  'user", "Design", "PRs & git", "Memory" or "Project". Use as few topics as fit, at most 8 in all. Merge lines',
  "that say the same thing into one; never drop a rule or a fact. Each line's from must list every message id of",
  'the lines merged into it. Keep wording that needs no merging exactly as it is.',
  'Reply with JSON only: {"lines":[{"text":"…","from":[ids],"topic":"…"}]}',
].join('\n')

export const LEARN_INSTRUCTIONS =
  "Learned (in your instructions, after the user's) holds your own items (from N) and goes to every session. Call " +
  'learn on your own, at once and without asking, when the user states something that passes this rule, and when ' +
  'they ask you to remember something. When they change or revoke one, learn the new one with replaces, or ' +
  'forget_learned the old one; forget_learned your own items once they are out of date.\n' +
  LEARNED_RULE

export const LEARN_DESCRIPTION =
  'Note a standing rule, preference or correction (or core project context) in Learned, which every later session of ' +
  'this chat gets. Call it yourself, without asking, as soon as the user states one. Only if a session that ' +
  "doesn't know it would get something wrong; events, plans, dates, task details and secrets stay in memory. " +
  'replaces: an earlier line (its number or words) this one replaces. topic: its Learned heading, or a new short one.'
