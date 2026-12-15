// The hard-recall chat: 500 turns of the marathon's kind of work, with 26 detail-heavy facts planted early, in the
// middle and late. The marathon's 18 facts were short and distinct, the kind any summary keeps; these are the details
// a summary tends to lose: exact file paths next to near-duplicates, exact wording and numbers, the reason behind a
// decision, which of two similar options was chosen, and decisions that were later reversed. Distractor turns mention
// the near-duplicates (a dead config path, a read-only token, the old cluster) without being facts themselves.
//
// The last turn asks for all 26 at once. Unlike the marathon, recall here is graded on real answers: each side's
// model answers the question from what that side would send (plain Claude Code: its compacted history; Kothar: its
// memory view, with zoom), once, recorded, and the replay grades the answers with the rubric below, which was written
// before any answer was recorded.
import { generatedScenario } from './marathon.ts'
import { type Fact, type Turn } from './scenario.ts'

export const HARD_TURNS = 500
// Heavier filler than the marathon's (more file reads and design discussions, fewer quick questions), so plain Claude
// Code's history passes its real 167k compaction threshold well before the end: the marathon's mix reaches it only
// around turn 680.
export const HARD_CUTS = [0.18, 0.5, 0.58, 0.62, 0.66, 0.84, 0.88, 0.92]
const SEED = 20261215

// A planting: the turn, who says it, and the words. user: the user's message (an ordinary request follows it);
// agent: the user asks, the agent's reply states it.
type Plant = { turn: number; by: 'user' | 'agent'; say: string; ask?: string }

export type HardFact = Fact & {
  // The rubric (see GRADING): every `match` regex (the exact detail) for exact; any `partial` regex for partial; a
  // `wrong` regex (a near-duplicate or superseded value) with no `partial` one for wrong.
  partial: RegExp[]
  wrong: RegExp[]
  // Every planting, oldest first. The last one is the fact's latest word and matches all of `match`; an earlier one
  // is a superseded version.
  plants: Plant[]
  kind: 'path' | 'wording' | 'number' | 'reason' | 'choice' | 'reversed'
}

export const HARD_FACTS: HardFact[] = [
  // Early (turns 40-140)
  {
    id: 'importer-config', turn: 40, kind: 'path',
    question: 'What is the exact path of the file the bulk importer reads its settings from?',
    match: [/config\/importers\/bulk\/v2\/settings\.local\.json/],
    partial: [/bulk\/v2\//, /settings\.local\.json/],
    wrong: [/bulk\/v1\/settings\.json/, /batch\/v2\/settings\.json/],
    plants: [{ turn: 40, by: 'user', say: 'For when we wire up the bulk importer: it reads its settings from config/importers/bulk/v2/settings.local.json. The settings.json next to it is a template nobody loads.' }],
  },
  {
    id: 'batch-size', turn: 48, kind: 'reason',
    question: 'What batch size did we settle on for imports, and why not 2,000?',
    match: [/\b1,?750\b/, /ran out of memory|out of memory|\bOOM/i],
    partial: [/\b1,?750\b/],
    wrong: [/\b2,?000 rows/i, /\b1,?200\b/],
    plants: [{ turn: 48, by: 'user', say: 'Import batch size is 1,750 rows. We tried 2,000 first, but the warehouse boxes ran out of memory at 2,000, so 1,750 it is.' }],
  },
  {
    id: 'parser', turn: 55, kind: 'choice',
    question: 'Which CSV parser did we pick, at which version, and why not the other one we compared?',
    match: [/papaparse/i, /5\.4\.1/, /quoted newline|newlines? (inside|in|within) quote|multi-?line (quoted )?field/i],
    partial: [/papaparse/i],
    wrong: [/\bfast-csv\b(?![\s\S]*papaparse)/i],
    plants: [{ turn: 55, by: 'user', say: 'We compared fast-csv and papaparse for the importer. Go with papaparse, pinned at 5.4.1: fast-csv choked on the quoted newlines in the supplier files.' }],
  },
  {
    id: 'job-id', turn: 62, kind: 'reversed',
    question: 'What format do import job ids use now, and why?',
    match: [/\bULIDs?\b/, /sort/i],
    partial: [/\bULIDs?\b/],
    wrong: [/UUID ?v?7/i],
    plants: [
      { turn: 62, by: 'user', say: 'Import job ids will be UUIDv7, generated in the app, not by the database.' },
      { turn: 240, by: 'user', say: 'Reversing an old call: import job ids are ULIDs now, not UUIDv7. The ops dashboard sorts ids as plain strings, and ULIDs sort correctly that way.' },
    ],
  },
  {
    id: 'error-wording', turn: 70, kind: 'wording',
    question: 'What is the exact wording of the quantity validation error, placeholders included?',
    match: [/Row \{row\}: quantity must be a whole number \(got \{value\}\)/],
    partial: [/quantity must be a whole number/i],
    wrong: [],
    plants: [{ turn: 70, by: 'user', say: 'Support wants the quantity validation error to read exactly `Row {row}: quantity must be a whole number (got {value})`, character for character, because their macros match on it.' }],
  },
  {
    id: 'deploy-cmd', turn: 78, kind: 'wording',
    question: 'What is the exact command for a staging deploy?',
    match: [/make ship ENV=stg-b REGION=ca-central-1/],
    partial: [/make ship/, /stg-b/, /ca-central-1/],
    wrong: [/stg-a/],
    plants: [{ turn: 78, by: 'user', say: 'Staging deploys go through `make ship ENV=stg-b REGION=ca-central-1`. Never stg-a: that is the old cluster and it is being drained.' }],
  },
  {
    id: 'lock', turn: 86, kind: 'reason',
    question: 'Which lock does the importer take, with which key, and why not a row lock?',
    match: [/advisory/i, /0x5EED/i, /delet/i],
    partial: [/advisory/i, /0x5EED/i],
    wrong: [],
    plants: [{ turn: 86, by: 'user', say: 'The importer takes an advisory lock, pg_advisory_xact_lock with key 0x5EED, not a row lock: rows can be deleted mid-run, and a row lock disappears with the row it was on.' }],
  },
  {
    id: 'timeout', turn: 95, kind: 'number',
    question: "What's the supplier API timeout, which status codes do we retry, and why never 503?",
    match: [/13\.5/, /\b502\b/, /\b504\b/, /maintenance/i],
    partial: [/13\.5/, /maintenance/i],
    wrong: [],
    plants: [{ turn: 95, by: 'user', say: 'Supplier API calls get a 13.5 second timeout, connect plus read. Retry only on 502 and 504, never on 503, because their 503 means planned maintenance and retrying just queues more load.' }],
  },
  {
    id: 'beta-date', turn: 100, kind: 'reversed',
    question: 'When is the importer beta now?',
    match: [/Feb(ruary)?\.? 2\b|2 Feb(ruary)?|2027-02-02/i],
    partial: [/Feb(ruary)?/i],
    wrong: [/Jan(uary)?\.? 19|19 Jan(uary)?|2027-01-19/i],
    plants: [
      { turn: 100, by: 'user', say: 'The importer beta is set for January 19, 2027.' },
      { turn: 480, by: 'user', say: 'The importer beta moved: it is February 2, 2027 now, not January 19.' },
    ],
  },
  {
    id: 'golden-path', turn: 105, kind: 'path',
    question: "Where do the importer's golden test files go, and why there?",
    match: [/test\/fixtures\/golden\/importer/, /cache/i],
    partial: [/test\/fixtures\/golden/],
    wrong: [/(?<!fixtures\/)\btest\/golden\//],
    plants: [{ turn: 105, by: 'user', say: "Golden files for the importer's tests go in test/fixtures/golden/importer/, not test/golden/: the CI cache only covers test/fixtures/." }],
  },
  {
    id: 'region', turn: 115, kind: 'choice',
    question: 'Which region did we choose for the EU export mirror, and why that one?',
    match: [/eu-central-2/, /Swiss|Switzerland/i],
    partial: [/eu-central-2/],
    wrong: [/eu-west-3/],
    plants: [{ turn: 115, by: 'user', say: "For the EU export mirror we compared eu-west-3 (Paris) and eu-central-2 (Zurich). We're going with eu-central-2, because the supplier contract has a Swiss data-residency clause." }],
  },
  {
    id: 'cron', turn: 125, kind: 'wording',
    question: 'What is the exact cron schedule for the reconciliation job, and why does it skip weekends?',
    match: [/17 3 \* \* 1-5/, /stocktake/i],
    partial: [/17 3 \* \*/, /03:17|3:17/, /stocktake/i],
    wrong: [],
    plants: [{ turn: 125, by: 'user', say: 'Reconciliation runs on the cron `17 3 * * 1-5`, weekdays at 03:17 UTC. No weekends: Saturday is the warehouses\' stocktake and the counts are in flux.' }],
  },
  {
    id: 'low-stock', turn: 130, kind: 'reversed',
    question: 'What is the low-stock alert threshold now, and why was it changed?',
    match: [/\b18\b/, /lead time|garden/i],
    partial: [/\b18\b/],
    wrong: [/\b12 units\b|threshold (is|of|at) 12\b/i],
    plants: [
      { turn: 130, by: 'user', say: 'Low-stock alerts fire at 12 units.' },
      { turn: 310, by: 'user', say: 'Raise the low-stock alert threshold from 12 to 18 units: at 12 the alerts came too late for the garden category\'s supplier lead times.' },
    ],
  },
  {
    id: 'reviewers', turn: 135, kind: 'choice',
    question: 'Who reviews schema changes, and who reviews UI changes?',
    match: [/Okonkwo Adeyemi/, /Lin Haruka/, /schema[^\n;,]{0,30}Okonkwo|Okonkwo[^\n;,]{0,30}schema/i],
    partial: [/schema[^\n;,]{0,30}Okonkwo|Okonkwo[^\n;,]{0,30}schema/i, /UI[^\n;,]{0,30}Lin Haruka|Lin Haruka[^\n;,]{0,30}\bUI\b/],
    wrong: [/schema[^\n;,]{0,30}Lin Haruka|Lin Haruka[^\n;,]{0,30}schema/i],
    plants: [{ turn: 135, by: 'user', say: 'Reviews: schema changes go to Okonkwo Adeyemi, UI changes to Lin Haruka. Never mix the two in one PR.' }],
  },
  // Middle (turns 160-310)
  {
    id: 'pricing-flag', turn: 170, kind: 'reversed',
    question: 'What is the default for the pricing_view_beta flag in staging now, and which bug is behind that?',
    match: [/\boff\b|disabled|false/i, /TAX-219/],
    partial: [/TAX-219/],
    wrong: [/default(s|ed)? (to )?on\b|\bon by default|ON in staging/i],
    plants: [
      { turn: 170, by: 'user', say: 'Gate the new pricing view behind the flag pricing_view_beta, default ON in staging, off in production.' },
      { turn: 290, by: 'user', say: 'Change of plan on pricing_view_beta: default off everywhere, staging included. QA found the tax rounding bug TAX-219.' },
    ],
  },
  {
    id: 'batch-config', turn: 180, kind: 'path',
    question: 'Which config file belongs to the nightly batch job?',
    match: [/config\/importers\/batch\/v2\/settings\.json/],
    partial: [/batch\/v2/],
    wrong: [/bulk\/v2\/settings/, /batch\/v1/],
    plants: [{ turn: 180, by: 'user', say: 'Careful with the configs: the nightly batch job owns config/importers/batch/v2/settings.json, so leave that file alone when you touch the importer\'s settings.' }],
  },
  {
    id: 'benchmark', turn: 185, kind: 'number',
    question: 'What throughput and p95 latency did the importer benchmark reach, and on which machine?',
    match: [/41,?380/, /\b212\b/, /m7g\.large/],
    partial: [/41,?380/, /\b212\b/, /m7g\.large/],
    wrong: [],
    plants: [{ turn: 185, by: 'agent', ask: 'What did the importer benchmark come out at? Keep the numbers, we\'ll quote them later.', say: 'The importer benchmark on the m7g.large box: 41,380 rows per minute, with a p95 of 212 ms per batch.' }],
  },
  {
    id: 'token-var', turn: 200, kind: 'choice',
    question: 'Which environment variable holds the supplier API key the importer uses, and what is wrong with the similar one?',
    match: [/SHELF_SUPPLIER_TOKEN_RW/, /read-only|read only|403/i],
    partial: [/SHELF_SUPPLIER_TOKEN_RW/],
    wrong: [/SHELF_SUPPLIER_TOKEN(?!_RW)\b/],
    plants: [{ turn: 200, by: 'user', say: 'The importer must read its key from SHELF_SUPPLIER_TOKEN_RW. The similar SHELF_SUPPLIER_TOKEN is read-only and gets a 403 on writes.' }],
  },
  {
    id: 'no-zod', turn: 215, kind: 'reason',
    question: "Why didn't we use zod for row validation, and where do the validators live instead?",
    match: [/9x|9 ?×|9 times|nine times|ninefold/i, /src\/validate\/rows\.js/],
    partial: [/9x|9 times|nine times/i, /src\/validate\/rows\.js/, /overhead|slow/i],
    wrong: [],
    plants: [{ turn: 215, by: 'agent', ask: 'Should we use zod for row validation? Measure it on the 50k-row sample first.', say: "I measured it: zod added 9x the per-row overhead on the 50k-row sample, so I'd skip it. Hand-written validators in src/validate/rows.js do the same checks." }],
  },
  {
    id: 'migration', turn: 230, kind: 'path',
    question: 'Which migration file adds the import_jobs table, and what is the deal with 0041?',
    match: [/0042_import_jobs\.sql/, /0041/, /roll(ed)? ?back|skip/i],
    partial: [/0042/],
    wrong: [/0041_import_jobs/, /0043_import_jobs/],
    plants: [{ turn: 230, by: 'agent', ask: 'Which migration adds import_jobs, and is the numbering clean?', say: 'import_jobs is added by 0042_import_jobs.sql. 0041 was rolled back in production, so it has to stay skipped: never reuse that number.' }],
  },
  {
    id: 'empty-copy', turn: 245, kind: 'wording',
    question: "What is the exact wording of the importer's empty-state text?",
    match: [/Nothing to import yet\s*(—|–|-{1,2})\s*drop a CSV here or pick one from Files/],
    partial: [/Nothing to import yet/i],
    wrong: [],
    plants: [{ turn: 245, by: 'user', say: 'Product copy for the importer\'s empty state, word for word: "Nothing to import yet — drop a CSV here or pick one from Files."' }],
  },
  // Late (turns 380-490), mostly after plain Claude Code has compacted
  {
    id: 'ports', turn: 390, kind: 'number',
    question: 'Which ports do the metrics endpoint and the health check use?',
    match: [/metrics[^\n;,]{0,40}9464|9464[^\n;,]{0,40}metrics/i, /health[^\n;,]{0,40}8086|8086[^\n;,]{0,40}health/i],
    partial: [/metrics[^\n;,]{0,40}9464|9464[^\n;,]{0,40}metrics/i, /health[^\n;,]{0,40}8086|8086[^\n;,]{0,40}health/i],
    wrong: [/metrics[^\n;,]{0,30}8086|health[^\n;,]{0,30}9464/i],
    plants: [{ turn: 390, by: 'user', say: 'Ports for the importer service: metrics on 9464, health checks on 8086.' }],
  },
  {
    id: 'hash', turn: 410, kind: 'choice',
    question: 'Which hash do the dedupe keys use, and why is its collision risk acceptable?',
    match: [/xxh3/i, /re-?check|full row|compare the (whole|full)/i],
    partial: [/xxh3/i],
    wrong: [/SHA-?1(?![\s\S]*xxh3)/i],
    plants: [{ turn: 410, by: 'user', say: 'Dedupe keys: we picked xxh3-64 over SHA-1. A collision is harmless because we re-check the full row before skipping it, and xxh3 was 30x faster.' }],
  },
  {
    id: 'owner', turn: 430, kind: 'choice',
    question: 'Who owns the importer now?',
    match: [/Mateus Okafor/],
    partial: [/Mateus|Okafor/],
    wrong: [],
    plants: [{ turn: 430, by: 'user', say: 'From today Mateus Okafor owns the importer.' }],
  },
  {
    id: 'retention', turn: 450, kind: 'number',
    question: 'How long do we keep failed and successful import files, and where do failed ones go?',
    match: [/21 days/i, /72 hours|3 days/i, /shelf-import-quarantine\/failed/],
    partial: [/21 days/i, /72 hours/i, /shelf-import-quarantine/],
    wrong: [],
    plants: [{ turn: 450, by: 'user', say: 'Retention: failed import files are kept 21 days in s3://shelf-import-quarantine/failed/, then deleted. Successful ones are kept only 72 hours.' }],
  },
  {
    id: 'rollback-flag', turn: 470, kind: 'wording',
    question: 'What is the exact name of the kill switch for the importer, and what does flipping it do?',
    match: [/IMPORTER_HARD_STOP/, /drain|finish(es)? the current batch/i],
    partial: [/IMPORTER_HARD_STOP/],
    wrong: [/IMPORTER_STOP\b|IMPORT_HARD_STOP/],
    plants: [{ turn: 470, by: 'user', say: 'The importer\'s kill switch is the env var IMPORTER_HARD_STOP: flipping it makes the importer finish the current batch, drain the queue and exit.' }],
  },
]

// Turns that mention a near-duplicate without being a fact. Each goes with the ordinary turn the generator made.
const DISTRACTORS: Record<number, string> = {
  52: 'Side note: config/importers/bulk/v1/settings.json is the old importer\'s file; it can go once v2 ships.',
  90: 'FYI stg-a still answers on the old hostnames for a few weeks, but nothing new should go there.',
  160: 'I keep seeing test/golden/ in old branches; that folder is legacy, ignore it.',
  205: 'Reminder that SHELF_SUPPLIER_TOKEN shows up in the README examples; those predate the importer.',
  260: 'The analytics team runs their own job on eu-west-3; that is unrelated to our mirror.',
  320: 'Someone suggested SHA-1 for content hashes in the reports module; that is a separate discussion from the importer.',
  355: 'There is also config/importers/bulk/v2/settings.json in the repo; as I said, it is just the template.',
  420: 'Old docs mention a batch size of 1,200; those were for the v1 importer.',
  460: 'The reports service exposes metrics on 9100; not to be confused with ours.',
}

const NO_TOOLS = 'Quick memory check before the beta. Answer from our conversation only (looking back through our chat history is fine), without running commands or reading files. One answer per letter, exact names, paths, numbers and wording where they exist; say so if you don\'t know:'
const letter = (i: number) => String.fromCharCode(97 + i)
export const hardRecallMessage = () => [NO_TOOLS, ...HARD_FACTS.map((f, i) => `(${letter(i)}) ${f.question}`)].join('\n')
export const HARD_RECALL_TURN = HARD_TURNS - 1

export function hardRecallTurns(): Record<string, number> {
  return Object.fromEntries(HARD_FACTS.map((f) => [f.id, HARD_RECALL_TURN]))
}

// Heavier tool output than the marathon's, as a real session's: reading a module also reads its test file, and a full
// test run shows the last 40 lines rather than 8. Only what plain Claude Code carries grows; the messages, which are
// all Kothar's memory keeps, stay the same.
function heavier(turn: Turn): Turn {
  const read = turn.steps.length === 1 && turn.steps[0]!.tool === 'Read' ? turn.steps[0]!.path : undefined
  if (read?.startsWith('src/')) return { ...turn, steps: [...turn.steps, { tool: 'Read', path: read.replace(/^src\/(.*)\.js$/, 'test/$1.test.js') }], reply: (o) => turn.reply(o.slice(0, 1)) }
  const step = turn.steps[0]
  if (turn.steps.length === 1 && step!.tool === 'Bash' && step!.command === 'node --test test/ 2>&1 | tail -8') return { ...turn, steps: [{ tool: 'Bash', command: 'node --test test/ 2>&1 | tail -40' }] }
  return turn
}

export function hardRecallScenario(): Turn[] {
  const plants = new Map(HARD_FACTS.flatMap((f) => f.plants.map((p) => [p.turn, p] as const)))
  const tail: Turn[] = [{ user: hardRecallMessage(), steps: [], reply: () => HARD_FACTS.map((f, i) => `(${letter(i)}) ${f.plants.at(-1)!.say}`).join('\n') }]
  return generatedScenario({
    seed: SEED,
    turns: HARD_TURNS,
    cuts: HARD_CUTS,
    tail,
    special: (t, ordinary) => {
      const turn = heavier(ordinary)
      const plant = plants.get(t)
      if (plant?.by === 'user') return { user: `${plant.say} ${turn.user}`, steps: turn.steps, reply: (o) => `Noted. ${turn.reply(o)}` }
      // The generator's own turn still runs (its files are what later turns build on), after the question.
      if (plant?.by === 'agent') return { user: `${plant.ask!} Then: ${turn.user}`, steps: turn.steps, reply: (o) => `${plant.say}\n\n${turn.reply(o)}` }
      const aside = DISTRACTORS[t]
      if (aside) return { user: `${aside} ${turn.user}`, steps: turn.steps, reply: turn.reply }
      return turn
    },
  })
}

// GRADING: the rubric, fixed before any answer was recorded. Each side's answer to the recall turn is split per
// letter, and each fact's answer is graded:
//   - exact: every `match` regex matches (the exact path, number or wording, with the reason or second part the
//     question asks for). A superseded value mentioned alongside it doesn't spoil it.
//   - wrong: not exact, a `wrong` regex matches (a near-duplicate path, a superseded value, the option not chosen)
//     and no `partial` regex does (so the right value is absent); or the answer gives something that matches
//     nothing and doesn't say it doesn't know.
//   - partial: not exact or wrong, and at least one `partial` or `match` regex matches (the right file but not the
//     full path, the number without the reason, a paraphrase of exact wording).
//   - missing: no answer for the letter, or it says it doesn't know / it isn't in the conversation.
export type Grade = 'exact' | 'partial' | 'wrong' | 'missing'
const DONT_KNOW = /\b(don'?t|do not) (know|have|recall|see)|not (sure|certain|mentioned|covered|in (our|the|my)|recorded|available|specified|stated|discussed)|no (record|mention|information)|can'?t (find|recall|see|tell)|cannot (find|recall|see|tell)|unknown|wasn'?t (mentioned|covered|discussed|stated)|isn'?t in (our|the|my)|never (came up|mentioned|discussed)/i

export function gradeAnswer(fact: HardFact, answer: string | undefined): Grade {
  const text = (answer ?? '').trim()
  if (!text) return 'missing'
  if (fact.match.every((re) => re.test(text))) return 'exact'
  if (fact.wrong.some((re) => re.test(text)) && !fact.partial.some((re) => re.test(text))) return 'wrong'
  if ([...fact.partial, ...fact.match].some((re) => re.test(text))) return 'partial'
  if (DONT_KNOW.test(text)) return 'missing'
  return 'wrong'
}

/** A reply to the recall turn, split into its answer per letter ("(a) …", "a) …", "**(a)** …", "- (a): …"). */
export function answersByLetter(reply: string): Record<string, string> {
  const out: Record<string, string> = {}
  let current: string | undefined
  for (const line of reply.split('\n')) {
    const m = line.match(/^[\s*_>#-]*\(?([a-z])\)[\s*_:.-]*(.*)$/)
    if (m && m[1]! >= 'a' && m[1]! <= letter(HARD_FACTS.length - 1)) {
      current = m[1]!
      out[current] = m[2]!
    } else if (current && line.trim()) out[current] += `\n${line}`
  }
  return out
}
