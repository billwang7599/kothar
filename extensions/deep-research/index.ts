import type {
  CompletionRequest,
  Extension,
  ExtensionAction,
  ExtensionContext,
  ExtensionHost,
  ExtensionListItem,
  ExtensionValues,
  ExtensionView,
  TurnSummary,
} from '@kothar/extension-api'
import { limitsFor, openResearch, planFromText, PROMPT_IDS, TEXT, type Investigation, type Outcome, type Ports } from './run.ts'
import { byCount, byDate, byName, orderOf, saveOrder, sortRows, sortView, type Order } from './list-sort.ts'
import { titleOf } from './title.ts'
import { ACTIVE, DEPTHS, DEPTH_LIMITS, moveToSpaceFolders, openStore, placesOf, type Depth, type Phase, type Run, type RunSummary, type StartedBy, type Store } from './store.ts'

export * from './report.ts'
export * from './run.ts'
export * from './store.ts'

// Deep Research: a long, multi-source investigation that ends in a cited report. An agent starts one with the
// deep_research tool, and so does the user, by turning on the composer's Deep research chip (their next messages go to
// the tool) or with New research in the Research popup. A plan of sub-questions waits for the user's go-ahead on the chat's bar; then each
// sub-question goes to a worker (a quiet child chat, on the Searching models) that searches and reads the web and
// returns findings with exact quotes. Kothar fetches each page itself and keeps a finding only if its quote is there.
// After a follow-up round or two on the gaps, the report is written from the kept findings only, with numbered
// citations made here from them, and saved as an artifact, else a note, else a file.
// Each run shows in the chat as a live card (a note view): the plan to approve or edit, its progress with Stop, then a
// link to the report, which opens beside the chat. Research (a launcher, ⌘⇧D) is a popup that lists this space's runs,
// or every space's, and reads a finished one's report beside the list.

// Put before the user's message while the chip is on (the prompt "chip").
export const CHIP_TEXT = [
  '[Deep research is on in this chat.] Call the deep_research tool with the message below as its question, word for',
  'word, then tell the user in a line that it started. Its report arrives in this chat when it’s done. Don’t research',
  'it yourself first. If the message clearly isn’t a question to research (thanks, a greeting, a question about a',
  'report you already gave), answer it normally instead.',
].join('\n')
const TOGGLE = 'research'
const REPORT = 'report'
const HISTORY = 'history'
const CARD = 'run'
const FETCH_TIMEOUT_MS = 20_000
const MAX_PAGE_BYTES = 3_000_000
const MAX_QUESTION = 2000

const PHASE_LABELS: Record<Phase, string> = {
  planning: 'Planning',
  awaiting: 'Plan waiting for you',
  researching: 'Researching',
  reviewing: 'Reviewing',
  writing: 'Writing',
  done: 'Done',
  stopped: 'Stopped',
  cancelled: 'Cancelled',
  failed: 'Failed',
}

/** A run's phase, as its row says it: "Researching 2 of 5". */
export function phaseText(run: Run): string {
  if (run.phase !== 'researching') return PHASE_LABELS[run.phase]
  const round = run.workers.filter((w) => w.round === run.round)
  const done = round.filter((w) => w.state !== 'running').length
  const total = run.round === 0 ? run.subQuestions.length : Math.max(round.length, done)
  return `Researching ${done} of ${total}`
}

const sourceCount = (run: Run) => Object.keys(run.sources).length

const SETTINGS_PAGES = ['General', 'Engines', 'Agents', 'Permissions', 'Appearance', 'Extensions', 'Community extensions']
const SETTINGS_SECTIONS = ['Models', 'Accounts', 'Subagents', 'Prompts', 'Context', 'Shortcuts', 'Tools']
const slug = (name: string) => name.toLowerCase().replace(/\s+/g, '-')

/** A link to the place in Settings an error names ("… in Settings → Engines → Models."), if it names one. */
export function settingsLinkOf(error: string): ExtensionView | undefined {
  const at = error.indexOf('Settings → ')
  if (at < 0) return undefined
  const steps: string[] = []
  let rest = error.slice(at + 'Settings'.length)
  for (;;) {
    if (!rest.startsWith(' → ')) break
    rest = rest.slice(3)
    const name = [...SETTINGS_PAGES, ...SETTINGS_SECTIONS].sort((x, y) => y.length - x.length).find((n) => rest.startsWith(n))
    if (!name) break
    steps.push(name)
    rest = rest.slice(name.length)
  }
  if (!steps[0] || !SETTINGS_PAGES.includes(steps[0])) return undefined
  // A section that has a page link of its own (models: Engines, Models) lands on it; else the page.
  const section = steps.slice(1).find((s) => SETTINGS_SECTIONS.includes(s) && s !== 'Tools')
  const page = section ? slug(section) : slug(steps[0])
  return { type: 'link', text: `Open ${steps.join(' → ')}`, url: `kothar:settings/${page}` }
}

type Caps = { workers: number; sources: number }
// A run being read, by its space and id: its report, or its evidence instead.
type Reading = { space: string; run: string; evidence: boolean }

// The 'podcast' capability as Research uses it (Podcast provides it); typed here, never imported from its files.
type PodcastMaker = { make(request: { chatId: string; title: string; text: string; source?: { kind: 'research'; ref: string } }): { id: string } }
// What the Research popup shows for a space: its search, whether it lists only that space, the New research form, and
// the run being read; picked: the user chose it, so a narrow popup shows the report rather than the list.
// folder: the space whose research the list shows (a space opens on its own); none is All, every space as a folder.
type Shelf = { query: string; folder?: string; composing: boolean; read?: Reading; picked: boolean }
type Settings = { depth: Depth; askFirst: boolean; caps: Caps }

// Each depth's own limit, as the Workers and Sources per research settings list them: "quick 4, standard 10, thorough 20".
const limitList = (key: 'workers' | 'sources') => DEPTHS.map((d) => `${d} ${DEPTH_LIMITS[d][key]}`).join(', ')

/** A depth button's tooltip, with its limits as the user's settings lower them (limitsFor). */
export function depthHint(depth: Depth, caps: Caps): string {
  const limits = limitsFor(depth, caps)
  return `${DEPTH_LIMITS[depth].subs} sub-questions, up to ${limits.workers} subagents and ${limits.sources} sources`
}

// A run's short title as a heading that wraps between words, and its whole question under it as quiet secondary text
// (shortened at a word, with the whole of it on hover), unless the title already is the whole question.
const QUESTION_SHOWN = 240
// A report as the reader shows it: without its own title and question at the top, which headOf draws above it (as a
// heading and quiet text). The saved and exported Markdown keeps them.
function bodyOf(markdown: string): string {
  const lines = markdown.split('\n')
  if (!lines[0]?.startsWith('# ')) return markdown
  let at = 1
  while (lines[at]?.trim() === '') at++
  if (/^_.*_$/.test(lines[at] ?? '')) {
    at++
    while (lines[at]?.trim() === '') at++
  }
  return lines.slice(at).join('\n')
}

// Who started a run, as its details say it quietly.
const STARTED_BY: Record<StartedBy, { label: string }> = {
  card: { label: 'Started by you' },
  bar: { label: 'Started by you' },
  you: { label: 'Started by you' },
  agent: { label: 'Started by the agent' },
}

function headOf(question: string): ExtensionView[] {
  const title = titleOf(question)
  const asked = question.replace(/\s+/g, ' ').trim()
  if (title.replace(/[?.!]$/, '') === asked.replace(/[?.!]$/, '')) return [{ type: 'heading', text: title }]
  const cut = asked.length > QUESTION_SHOWN ? `${asked.slice(0, QUESTION_SHOWN).replace(/\s+\S*$/, '')}…` : asked
  return [
    { type: 'heading', text: title },
    { type: 'text', text: cut, small: true, tone: 'muted', ...(cut !== asked && { hint: asked }) },
  ]
}

/** What the agent reads when a run it didn't wait for is over: what came of it, and where its report is. */
export function reportFor(outcome: Outcome, run: Pick<Run, 'id' | 'question'>): string {
  const lines = [`Research ${run.id}: ${run.question}`, '']
  if (outcome.status === 'failed') {
    lines.push(`It failed: ${outcome.error ?? 'no reason given'}. Tell the user, and offer to try again.`)
    return lines.join('\n')
  }
  if (outcome.status === 'cancelled') {
    lines.push(`It didn’t finish: ${outcome.error ?? 'it stopped before any research ran'}. Tell the user, and offer to try again.`)
    return lines.join('\n')
  }
  lines.push(outcome.status === 'partial' ? 'It finished with a partial report (it stopped early or hit its budget).' : 'It finished.')
  if (outcome.sources !== undefined) lines.push(`Sources cited: ${outcome.sources}.`)
  const place = outcome.report
  if (place) lines.push(place.kind === 'file' ? `Report saved as the file ${place.ref}` : `Report saved as the ${place.kind} “${place.title}”.`)
  if (outcome.error) lines.push(outcome.error)
  if (outcome.summary) lines.push('', 'Summary:', outcome.summary)
  lines.push('', 'Tell the user what it found and where the report is.')
  return lines.join('\n')
}

// Fetches a page as a browser would ask for it, for checking quotes: text only, cut at MAX_PAGE_BYTES.
async function fetchPage(url: string, signal: AbortSignal) {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, timeout]),
    redirect: 'follow',
    headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Kothar-DeepResearch', accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const contentType = response.headers.get('content-type') ?? ''
  if (/pdf|image|audio|video|octet-stream/i.test(contentType)) throw new Error(`Can't read ${contentType}`)
  const reader = response.body?.getReader()
  if (!reader) return { body: await response.text(), contentType }
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
    if (size > MAX_PAGE_BYTES) {
      await reader.cancel()
      break
    }
  }
  return { body: new TextDecoder().decode(Buffer.concat(chunks)), contentType }
}

export type DeepResearchOptions = {
  // Tests pass fakes for the model, the web and the workers.
  complete?: (host: ExtensionHost, request: CompletionRequest) => Promise<string>
  fetchPage?: Ports['fetchPage']
  investigate?: Ports['investigate']
}

export function createDeepResearchExtension(options: DeepResearchOptions = {}): Extension {
  let host: ExtensionHost | undefined
  let values: ExtensionValues = {}
  let research: ReturnType<typeof openResearch> | undefined
  let store: Store | undefined
  // Workers running for runs, by chat id: their replies come back through onTurnCompleted.
  const workers = new Map<string, { resolve: (result: Investigation) => void; run: string }>()
  // The runs whose plan the user is editing in their card.
  const editing = new Set<string>()
  // By space: the run the report dock beside its chats shows, which may be another space's.
  const docked = new Map<string, Reading>()
  // By space the popup was opened from: what it shows.
  const shelves = new Map<string, Shelf>()
  const shelfOf = (h: ExtensionHost, spaceId: string) => {
    let shelf = shelves.get(spaceId)
    if (!shelf) shelves.set(spaceId, (shelf = { query: '', ...(isSpace(h, spaceId) && { folder: spaceId }), composing: false, picked: false }))
    return shelf
  }
  const popupDepth = new Map<string, Depth>()

  // Each sub-question to a quiet child of the run's space, on the model list the settings pick.
  const investigate: Ports['investigate'] = (run, prompt, label, signal) =>
    new Promise<Investigation>((resolve) => {
      const h = host!
      // Planning is Plan's list: with Plan off, there's no such list, so its workers search on Searching.
      const planning = values.workerRole === 'planning' && h.extensionEnabled('plan')
      const role = values.workerRole === 'workers' || values.workerRole === 'chat' || planning ? (values.workerRole as string) : 'searching'
      let chatId: string
      try {
        // Workers are part of Kothar, so this needs nothing else: a child chat counts toward Settings → Workers' limit,
        // and one over it waits for a slot. The setting is read as each worker starts, so a change applies mid-run.
        const shown = values.showWorkers === true
        // Below the chat that asked: its space, Home, or a worker that runs research for its lead (so a worker's
        // research doesn't wait for the slot that worker holds).
        chatId = h.createChat({ name: label, parentId: run.chatId, role, quiet: true, ...(shown && { showReport: true }) }).id
      } catch (error) {
        return resolve({ reply: '', error: error instanceof Error ? error.message : String(error) })
      }
      const record = run.workers.findLast((w) => w.chatId === '' && w.state === 'running')
      if (record) record.chatId = chatId
      workers.set(chatId, { resolve, run: run.id })
      const stop = () => {
        try {
          h.interrupt(chatId)
        } catch {
          // Gone already.
        }
      }
      if (signal.aborted) stop()
      else signal.addEventListener('abort', stop, { once: true })
      h.send(chatId, prompt)
    })

  const ensure = (h: ExtensionHost) => {
    host = h
    if (research) return research
    const places = placesOf(h)
    moveToSpaceFolders(places)
    store = openStore(places)
    const s = store
    research = openResearch({
      host: h,
      store: s,
      complete: (request) => (options.complete ? options.complete(h, request) : h.complete(request)),
      fetchPage: options.fetchPage ?? fetchPage,
      investigate: options.investigate ?? investigate,
      changed(run) {
        try {
          h.refresh(run.spaceId)
          if (run.chatId !== run.spaceId) h.refresh(run.chatId)
        } catch {
          // A chat that went has nothing to redraw.
        }
      },
    })
    return research
  }

  const settingsOf = (context: { values: ExtensionValues }): Settings => {
    const v = context.values
    const depth: Depth = DEPTHS.includes(v.depth as Depth) ? (v.depth as Depth) : 'quick'
    return {
      depth,
      askFirst: v.askFirst !== false,
      caps: { workers: Number(v.maxWorkers) || 0, sources: Number(v.maxSources) || 0 },
    }
  }

  const spaceOf = (h: ExtensionHost, chatId: string) => h.space(chatId)?.id ?? chatId
  // A space keeps its own context; Home, which is also top level, keeps none.
  const isSpace = (h: ExtensionHost, chatId: string) => h.chat(chatId)?.keepsContext === true

  /**
   * Starts a run for a chat: its id at once, and its outcome once it's over. waitOn: the chat whose turn shows the plan
   * bar.
   */
  const begin = (
    h: ExtensionHost,
    context: { values: ExtensionValues },
    // byYou: the user started it (New research, Run again), not an agent's tool call.
    spec: { chatId: string; question: string; depth?: Depth; waitOn?: string; background?: boolean; byYou?: boolean },
  ): { run: Run; outcome: Promise<Outcome> } => {
    values = context.values
    const engine = ensure(h)
    const settings = settingsOf(context)
    const depth = spec.depth ?? settings.depth
    const question = spec.question.trim().slice(0, MAX_QUESTION)
    if (!question) throw new Error('Give a question to research')
    const spaceId = spaceOf(h, spec.chatId)
    const run = engine.create({ chatId: spec.chatId, spaceId, question, depth, limits: limitsFor(depth, settings.caps), ...(spec.background && { background: true }) })
    // The run's live card in the chat: its plan, progress and Stop, then the report's link.
    try {
      h.note(spec.chatId, titleOf(question), { view: { id: CARD, key: run.id } })
    } catch {
      // The chat went; the run goes on and shows in Research.
    }
    // A worker's run goes ahead without the plan to approve: its lead chose to run it, and no one watches a worker's
    // own view to approve it.
    const byWorker = h.chat(spec.chatId)?.worker === true
    return {
      run,
      outcome: engine.execute(run.id, {
        askFirst: settings.askFirst && !byWorker,
        startedBy: spec.byYou && !byWorker ? 'you' : 'agent',
        ...(spec.waitOn && { waitOn: spec.waitOn }),
      }),
    }
  }

  /** Starts a run for a chat and waits for its report. */
  const start = async (h: ExtensionHost, context: { values: ExtensionValues }, spec: Parameters<typeof begin>[2]): Promise<Outcome> => begin(h, context, spec).outcome

  // A run the agent didn't wait for: its outcome goes to the chat that asked as a report, which wakes its agent to tell
  // the user. A run the user cancelled has nothing to tell.
  const deliver = (h: ExtensionHost, outcome: Outcome, run: Run) => {
    if (outcome.status === 'cancelled' && !outcome.error) return
    try {
      h.report(run.chatId, { name: titleOf(run.question), text: reportFor(outcome, run), ...(outcome.status === 'failed' && { error: outcome.error ?? 'It failed' }) })
    } catch {
      // The chat went or was archived: the run's card and Research still have it.
    }
  }

  const duration = (run: Run) => {
    const ms = Date.parse(run.endedAt ?? run.startedAt) - Date.parse(run.startedAt)
    const minutes = Math.floor(ms / 60_000)
    const seconds = Math.round((ms % 60_000) / 1000)
    return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`
  }

  const placeText = (run: Run) => {
    if (!run.report) return undefined
    const { kind, title, ref } = run.report
    if (kind === 'artifact') return `Saved as the artifact “${title}”.`
    if (kind === 'note') return `Saved as the note “${title}”.`
    return `Saved as ${ref}.`
  }

  const subDot = (run: Run, sub: number): ExtensionListItem['dot'] => {
    const ws = run.workers.filter((w) => w.sub === sub)
    if (ws.some((w) => w.state === 'running')) return 'accent'
    return ws.length ? 'success' : 'faint'
  }

  // A run's card in the chat: the plan to approve or edit, then live progress with Stop, then a compact link to the
  // report once it's written.
  const cardView = (run: Run): ExtensionView => {
    const active = ACTIVE.includes(run.phase)
    const question = headOf(run.question)
    if (run.phase === 'awaiting' && editing.has(run.id)) {
      return {
        type: 'stack',
        children: [
          { type: 'row', children: [{ type: 'badge', text: 'Research', tone: 'accent' }, { type: 'text', text: 'Edit the plan', small: true, tone: 'muted' }] },
          ...question,
          {
            type: 'form',
            key: `plan-${run.id}`,
            fields: [{ name: 'subs', label: 'Sub-questions, one per line', value: run.subQuestions.join('\n'), rows: Math.max(4, run.subQuestions.length + 1) }],
            submit: { label: 'Start research', action: 'start-edited' },
            cancel: { label: 'Back', action: { name: 'edit-done' } },
          },
        ],
      }
    }
    if (run.phase === 'awaiting') {
      return {
        type: 'stack',
        children: [
          { type: 'row', children: [{ type: 'badge', text: PHASE_LABELS.awaiting, tone: 'accent' }, { type: 'text', text: run.depth, small: true, tone: 'muted' }] },
          ...question,
          { type: 'list', label: 'Plan', items: run.subQuestions.map((q, i) => ({ key: String(i), label: q, dot: 'faint' as const })) },
          {
            type: 'row',
            children: [
              { type: 'button', label: 'Start', variant: 'primary', action: { name: 'start' } },
              { type: 'button', label: 'Edit', action: { name: 'edit' }, hint: 'Change the sub-questions before it starts' },
              { type: 'button', label: 'Cancel', variant: 'ghost', action: { name: 'cancel' } },
            ],
          },
        ],
      }
    }
    if (active) {
      return {
        type: 'stack',
        children: [
          {
            type: 'row',
            justify: 'between',
            children: [
              {
                type: 'row',
                children: [
                  { type: 'badge', text: phaseText(run), tone: 'accent' },
                  { type: 'elapsed', since: Date.parse(run.startedAt), small: true, tone: 'muted' },
                  { type: 'text', text: `${sourceCount(run)} sources`, small: true, tone: 'muted' },
                ],
              },
              ...(run.phase === 'planning'
                ? []
                : [{ type: 'button' as const, label: 'Stop', variant: 'ghost' as const, action: { name: 'stop' }, hint: 'Writes a partial report' }]),
            ],
          },
          ...question,
          ...(run.subQuestions.length
            ? [{ type: 'list' as const, label: 'Sub-questions', items: run.subQuestions.map((q, i) => ({ key: String(i), label: q, detail: workersText(run, i), dot: subDot(run, i) })) }]
            : []),
        ],
      }
    }
    // Over: the link to its report, or why there's none.
    const report = store?.readReport(run.spaceId, run.id)
    const sources = sourceCount(run)
    const badge: ExtensionView = report
      ? { type: 'badge', text: run.partial ? 'Partial report' : 'Report', tone: run.partial ? 'warning' : 'success' }
      : { type: 'badge', text: PHASE_LABELS[run.phase], tone: run.phase === 'failed' ? 'error' : 'muted' }
    const link = run.error ? settingsLinkOf(run.error) : undefined
    return {
      type: 'stack',
      gap: 'tight',
      children: [
        {
          type: 'row',
          justify: 'between',
          children: [
            { type: 'row', children: [badge, { type: 'text', text: `${sources} source${sources === 1 ? '' : 's'} · ${duration(run)}`, small: true, tone: 'muted' }] },
            {
              type: 'row',
              justify: 'end',
              children: [
                ...(report ? [{ type: 'button' as const, label: 'Open report', variant: 'primary' as const, action: { name: 'report' } }] : []),
                ...(endedEarly(run) ? [againButton(run, { name: 'again' }, report ? 'normal' : 'primary')] : []),
                runMenu(run),
              ],
            },
          ],
        },
        ...question,
        ...(run.error ? [{ type: 'text' as const, text: run.error, tone: 'error' as const, small: true }] : []),
        ...(link ? [link] : []),
      ],
    }
  }

  // A run that failed, was stopped or whose plan was cancelled: it can run again, the same question at the same depth.
  const endedEarly = (run: Pick<Run, 'phase'>) => run.phase === 'failed' || run.phase === 'stopped' || run.phase === 'cancelled'
  const againButton = (run: Pick<Run, 'depth'>, action: ExtensionAction, variant: 'normal' | 'primary' | 'ghost'): ExtensionView => ({
    type: 'button',
    label: 'Run again',
    variant,
    action,
    hint: `Research the same question again, ${run.depth}`,
  })

  // Starts a run again from the one before: in the chat that asked, else (that chat gone) its space.
  const runAgain = (h: ExtensionHost, context: { values: ExtensionValues }, ref: { space: string; run: string }) => {
    const run = store!.read(ref.space, ref.run)
    if (!run) throw new Error('This research was deleted')
    const live = (id: string) => {
      const chat = h.chat(id)
      return chat !== undefined && !chat.archived
    }
    const chatId = live(run.chatId) ? run.chatId : live(run.spaceId) ? run.spaceId : undefined
    if (!chatId) throw new Error('The chat this research is in is gone')
    const next = begin(h, context, { chatId, question: run.question, depth: run.depth, byYou: true })
    void next.outcome.catch((error) => h.error(error instanceof Error ? error.message : String(error)))
    return { space: next.run.spaceId, run: next.run.id }
  }

  // The rarer things to do with a finished run.
  const runMenu = (run: Run): ExtensionView => ({
    type: 'menu',
    label: `More for ${titleOf(run.question)}`,
    items: [
      { label: 'Show evidence', action: { name: 'evidence', value: run.id }, hint: 'Every finding, kept or dropped' },
      { type: 'divider' },
      {
        label: 'Delete research',
        danger: true,
        action: { name: 'delete', value: run.id },
        confirm: { text: 'Delete this research?', body: 'Its plan, evidence and report here go. A report saved as an artifact or a note stays.', ok: 'Delete', danger: true },
      },
    ],
  })

  // The report, or the run's evidence: each finding with its quote and why it was kept or dropped.
  // meta: a quiet line before it all, such as where and when it ran.
  const reportView = (run: Run, evidence: boolean, meta?: ExtensionView): ExtensionView => {
    const report = store?.readReport(run.spaceId, run.id)
    const where = placeText(run)
    const badge = evidence || run.partial ? [{ type: 'badge' as const, text: evidence ? 'Evidence' : 'Partial report', tone: evidence ? ('muted' as const) : ('warning' as const) }] : []
    const top: ExtensionView = {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'row', children: [...badge, ...(meta ? [meta] : [])] },
        {
          type: 'row',
          justify: 'end',
          children: [
            ...(report && !evidence
              ? [
                  { type: 'copy' as const, text: report, label: 'Copy', hint: 'Copy the report as Markdown' },
                  { type: 'download' as const, text: report, filename: `research-${run.id}.md`, label: 'Download', mimeType: 'text/markdown' },
                ]
              : []),
            // While an extension makes podcasts (the 'podcast' capability, such as Podcast's): the report as an episode.
            ...(report && !evidence && host?.use<PodcastMaker>('podcast')
              ? [{ type: 'button' as const, label: 'Make podcast', variant: 'ghost' as const, action: { name: 'podcast', value: run.id }, hint: 'Two hosts talk the report through, recorded on this Mac' }]
              : []),
            { type: 'button', label: evidence ? 'Report' : 'Evidence', variant: 'ghost', action: { name: evidence ? 'report' : 'evidence', value: run.id } },
          ],
        },
      ],
    }
    if (!evidence) {
      return { type: 'stack', children: [top, ...(where ? [{ type: 'text' as const, text: where, tone: 'muted' as const, small: true }] : []), ...(report ? [...headOf(run.question), { type: 'markdown' as const, text: bodyOf(report) }] : [{ type: 'empty' as const, text: 'This research has no report.' }])] }
    }
    const items: ExtensionListItem[] = run.findings.map((f) => ({
      key: f.id,
      label: f.claim,
      excerpt: { text: `“${f.quote}”` },
      detail: f.dropped ? `Dropped: ${f.dropped}` : (run.sources[f.url]?.title ?? f.title),
      dot: f.verified ? 'success' : 'faint',
      link: { text: new URL(f.url).hostname, url: f.url },
    }))
    return { type: 'stack', children: [top, ...headOf(run.question), { type: 'list', label: 'Findings', items, empty: 'No findings.' }] }
  }

  // Hands a run's report to whichever extension makes podcasts; its card shows in the run's space.
  const makePodcast = (h: ExtensionHost, runId: unknown) => {
    const run = store!.all().find((r) => r.id === runId)
    const report = run && store!.readReport(run.spaceId, run.id)
    const podcast = h.use<PodcastMaker>('podcast')
    if (!run || !report) throw new Error('This research has no report')
    if (!podcast) throw new Error('Turn on Podcast in Settings → Extensions first')
    podcast.make({ chatId: run.spaceId, title: run.question, text: bodyOf(report), source: { kind: 'research', ref: run.id } })
    return run
  }

  const deleteRun = (h: ExtensionHost, chatId: string, spaceId: string, runId: string) => {
    if (research!.isLive(runId)) throw new Error('Stop the research first')
    store!.remove(spaceId, runId)
    editing.delete(runId)
    const shows = (r?: Reading) => r?.space === spaceId && r.run === runId
    for (const shelf of shelves.values()) {
      if (!shows(shelf.read)) continue
      delete shelf.read
      shelf.picked = false
    }
    for (const [key, shown] of docked) {
      if (!shows(shown)) continue
      docked.delete(key)
      if (key === spaceOf(h, chatId)) h.closePanel(chatId, REPORT)
    }
  }

  // Shows a run's report, or its evidence, in the dock beside a chat.
  const openReport = (h: ExtensionHost, chatId: string, shown: Reading) => {
    docked.set(spaceOf(h, chatId), shown)
    h.showPanel(chatId, REPORT)
    h.refresh(chatId)
  }

  const newView = (h: ExtensionHost, spaceId: string, settings: Settings): ExtensionView => {
    const depth = popupDepth.get(spaceId) ?? settings.depth
    const name = h.chat(spaceId)?.name
    return {
      type: 'stack',
      gap: 'loose',
      children: [
        {
          type: 'stack',
          gap: 'tight',
          children: [
            { type: 'text', text: `It runs in ${name ? `“${name}”` : 'this chat'}, and its card shows progress there.`, small: true },
            { type: 'text', text: 'Subagents search and read the web; the report cites only quotes found on their pages.', tone: 'muted', small: true },
          ],
        },
        {
          type: 'row',
          children: [
            { type: 'text', text: 'Depth', small: true, tone: 'muted' },
            {
              type: 'segmented',
              label: 'Depth',
              value: depth,
              action: 'depth',
              options: DEPTHS.map((d) => ({ value: d, label: d[0]!.toUpperCase() + d.slice(1), hint: depthHint(d, settings.caps) })),
            },
            { type: 'link', text: 'Default in Settings', url: 'kothar:settings/extension:deep-research' },
          ],
        },
        {
          type: 'form',
          key: `new-${spaceId}`,
          fields: [{ name: 'question', label: 'What should be researched?', placeholder: 'Such as: How do heat pumps compare with gas boilers on running cost in the UK?', rows: 4 }],
          submit: { label: 'Research', action: 'start-new' },
          cancel: { label: 'Cancel', action: { name: 'back' } },
        },
      ],
    }
  }

  // Where a run lives, as its row says it: its space (or Home), or the worker in its space.
  const whereOf = (h: ExtensionHost, run: Pick<RunSummary, 'spaceId' | 'chatId'>) => {
    const space = h.chat(run.spaceId)?.name ?? 'A deleted chat'
    if (run.chatId === run.spaceId) return space
    const chat = h.chat(run.chatId)
    return chat ? `${chat.name} in ${space}` : space
  }

  // When a run started: the time today, the day this year, else the date.
  const whenOf = (h: ExtensionHost, iso: string) => {
    const at = new Date(iso)
    const now = h.now()
    if (Number.isNaN(at.getTime())) return ''
    if (at.toDateString() === now.toDateString()) return at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    const day: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
    if (at.getFullYear() !== now.getFullYear()) day.year = 'numeric'
    return at.toLocaleDateString('en-US', day)
  }

  const statusOf = (run: RunSummary): { text: string; tone: ExtensionListItem['dot'] } => {
    if (ACTIVE.includes(run.phase)) return { text: PHASE_LABELS[run.phase], tone: 'accent' }
    if (run.phase === 'done') return run.partial ? { text: 'Partial', tone: 'warning' } : { text: 'Done', tone: 'success' }
    if (run.phase === 'failed') return { text: 'Failed', tone: 'error' }
    return { text: PHASE_LABELS[run.phase], tone: 'muted' }
  }

  const marksOf = (text: string, query: string): [number, number][] => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const at = text.toLowerCase().indexOf(q)
    return at < 0 ? [] : [[at, at + q.length]]
  }

  // A run's row: a written report reads in the popup; anything else opens its chat at its card.
  const historyRow = (h: ExtensionHost, run: RunSummary, shelf: Shelf, selected: boolean): ExtensionListItem => {
    const status = statusOf(run)
    const label = titleOf(run.question)
    const marks = marksOf(label, shelf.query)
    const ref = { space: run.spaceId, run: run.id }
    const where = !shelf.folder || run.chatId !== run.spaceId ? whereOf(h, run) : undefined
    const active = ACTIVE.includes(run.phase)
    return {
      key: `${run.spaceId}/${run.id}`,
      label,
      ...(marks.length && { marks }),
      detail: [status.text, where, whenOf(h, run.startedAt)].filter(Boolean).join(' · '),
      dot: status.tone,
      selected,
      ...(run.report
        ? { action: { name: 'read', value: ref } }
        : { action: { name: 'open', value: ref } }),
      ...(active && run.phase !== 'awaiting' && { button: { label: 'Stop', action: { name: 'stop', value: ref }, hint: 'Writes a partial report' } }),
      ...(endedEarly(run) && { button: { label: 'Run again', action: { name: 'again', value: ref }, hint: `Again, ${run.depth}` } }),
    }
  }

  // The report pane: where and when the run ran, Beside chat, then the report (which starts with the question) or its
  // evidence.
  const metaOf = (h: ExtensionHost, run: Run): ExtensionView => {
    const sources = sourceCount(run)
    const by = run.startedBy && STARTED_BY[run.startedBy]
    return {
      type: 'text',
      text: [whereOf(h, run), `${sources} source${sources === 1 ? '' : 's'}`, whenOf(h, run.startedAt), by?.label].filter(Boolean).join(' · '),
      small: true,
      tone: 'muted',
    }
  }

  const readerView = (h: ExtensionHost, run: Run, evidence: boolean): ExtensionView => {
    return {
      type: 'stack',
      gap: 'normal',
      children: [
        {
          type: 'row',
          justify: 'between',
          children: [
            metaOf(h, run),
            {
              type: 'button',
              label: 'Beside chat',
              action: { name: 'beside', value: { space: run.spaceId, run: run.id } },
              hint: 'Keep the report beside the chat',
            },
          ],
        },
        reportView(run, evidence),
      ],
    }
  }

  // The orders the side list can be in: the folders at All, and a folder's runs (or a search's). Today's is the default.
  const FOLDER_SORTS = [byDate('activity', 'Last activity'), byName(), byCount('count', 'Runs'), byDate('created', 'Created')]
  const RUN_SORTS = [byDate('started', 'Started'), byName('question', 'Question')]
  const folderOrder = (h: ExtensionHost): Order => orderOf(h, 'folders', FOLDER_SORTS, { by: 'activity', direction: 'desc' })
  const runOrder = (h: ExtensionHost): Order => orderOf(h, 'runs', RUN_SORTS, { by: 'started', direction: 'desc' })

  // The folders at All: every space, and Home when it has research, each with its runs and when the newest started.
  // This space leads whatever the order.
  const foldersOf = (h: ExtensionHost, runs: RunSummary[], spaceId: string): ExtensionListItem[] => {
    const ids = h.chats().filter((c) => c.parentId === undefined && c.keepsContext && !c.archived).map((c) => c.id)
    for (const run of runs) if (!ids.includes(run.spaceId) && h.chat(run.spaceId)) ids.push(run.spaceId)
    const newest = (id: string) => runs.find((r) => r.spaceId === id)?.startedAt ?? ''
    const folders = ids.map((id) => ({ id, count: runs.filter((r) => r.spaceId === id).length, at: newest(id) }))
    return sortRows(
      folders,
      folderOrder(h),
      { activity: (f) => f.at, name: (f) => h.chat(f.id)?.name ?? f.id, count: (f) => f.count, created: (f) => h.chat(f.id)?.createdAt },
      (f) => f.id === spaceId,
    ).map(({ id, count, at }) => ({
      key: id,
      label: h.chat(id)?.name ?? id,
      detail: [`${count} ${count === 1 ? 'run' : 'runs'}`, at && whenOf(h, at)].filter(Boolean).join(' · '),
      ...(id === spaceId && { badges: [{ text: 'This space', tone: 'muted' as const }] }),
      action: { name: 'folder', value: id },
    }))
  }

  // The Research popup: one space's runs (the chat's own, at first), or All: every space as a folder, beside the report
  // being read or the New research form. A search at All searches every space's.
  const historyView = (h: ExtensionHost, spaceId: string, settings: Settings): ExtensionView => {
    const shelf = shelfOf(h, spaceId)
    const all = store!.all()
    // A folder whose space went is left for All.
    if (shelf.folder && !h.chat(shelf.folder)) delete shelf.folder
    const folder = shelf.folder
    const folderName = folder ? (h.chat(folder)?.name ?? 'This space') : undefined
    const q = shelf.query.trim().toLowerCase()
    const scoped = all.filter((run) => !folder || run.spaceId === folder)
    const atFolders = !folder && !q
    const runs = sortRows(
      scoped.filter((run) => !q || run.question.toLowerCase().includes(q) || whereOf(h, run).toLowerCase().includes(q)),
      runOrder(h),
      { started: (r) => r.startedAt, question: (r) => r.question },
    )
    const picked = shelf.read && runs.find((r) => r.spaceId === shelf.read!.space && r.id === shelf.read!.run && r.report)
    const shown = picked ?? (q ? undefined : runs.find((r) => r.report))
    const run = shown && store!.read(shown.spaceId, shown.id)
    if (!picked) shelf.picked = false
    const evidence = !!picked && shelf.read!.evidence
    const none = scoped.length === 0 && !q
    const up: ExtensionAction = { name: 'folder', value: null }
    const crumbs: ExtensionView = {
      type: 'breadcrumb',
      label: 'Research folders',
      items: folder ? [{ label: 'All', action: up, hint: 'Every space’s research' }, { label: folderName! }] : [{ label: 'All' }],
      ...(folder && { up }),
    }
    const listing: ExtensionView[] =
      none
        ? []
        : atFolders
          ? [{ type: 'list', label: 'Spaces', items: foldersOf(h, all, spaceId), empty: 'No spaces yet.' }]
          : [
              {
                type: 'list',
                label: 'Research',
                items: runs.map((r) => historyRow(h, r, shelf, !shelf.composing && r === shown)),
                empty: folder ? 'No research here matches.' : 'No research matches.',
              },
            ]
    const side: ExtensionView = {
      type: 'stack',
      gap: 'normal',
      children: [
        {
          type: 'row',
          justify: 'between',
          children: [
            crumbs,
            { type: 'button', label: 'New research', variant: 'primary', action: { name: 'compose' }, hint: 'In the chat you’re in' },
          ],
        },
        ...(none
          ? []
          : [
              {
                type: 'row',
                children: [
                  {
                    type: 'search',
                    key: folder ?? 'all',
                    value: shelf.query,
                    placeholder: folder ? `Search ${folderName}` : 'Search all research',
                    label: folder ? `Search ${folderName}’s research` : 'Search all research',
                    action: 'search',
                    autofocus: true,
                  },
                  atFolders ? sortView(FOLDER_SORTS, folderOrder(h), 'sort-folders') : sortView(RUN_SORTS, runOrder(h), 'sort-runs'),
                ],
              } as ExtensionView,
            ]),
        ...listing,
      ],
    }
    if (shelf.composing) {
      const main: ExtensionView = {
        type: 'stack',
        gap: 'loose',
        children: [{ type: 'heading', text: 'New research' }, newView(h, spaceId, settings)],
      }
      return { type: 'split', side, main, open: true, back: { name: 'back' } }
    }
    if (run && shown) return { type: 'split', side, main: readerView(h, run, evidence), open: shelf.picked, back: { name: 'back' } }
    if (!none) {
      const text = q ? 'Pick a research to read its report.' : 'Nothing here has a report yet. A running research shows its progress in its card in the chat.'
      return { type: 'split', side, main: { type: 'empty', text }, open: false }
    }
    const elsewhere = !!folder && all.length > 0
    const main: ExtensionView = folder
      ? {
          type: 'empty',
          title: 'No research in this space yet',
          text: 'Turn on Research in the message box, or start one with New research.',
          ...(elsewhere && { action: { type: 'button', label: 'Show all spaces', action: up } }),
        }
      : { type: 'empty', title: 'No research yet', text: 'Turn on Research in the message box of any chat, or start one with New research.' }
    return { type: 'split', side, main }
  }

  // The log entry of a run's card in a chat, to scroll to it.
  const cardEntry = (h: ExtensionHost, chatId: string, runId: string) => {
    const at = h.read(chatId).findLastIndex((e) => e.type === 'extension.note' && e.view?.id === CARD && e.view.key === runId)
    return at < 0 ? undefined : at
  }

  // Opens the chat a run lives in, scrolled to its card. A worker that asked for it and is gone leaves its space.
  const openRun = (h: ExtensionHost, from: string, ref: { space: string; run: string }) => {
    const run = store!.read(ref.space, ref.run)
    if (!run) throw new Error('This research was deleted')
    const live = (id: string) => {
      const chat = h.chat(id)
      return chat !== undefined && !chat.archived
    }
    const target = live(run.chatId) ? run.chatId : live(run.spaceId) ? run.spaceId : undefined
    if (!target) throw new Error('The chat this research is in is gone')
    const entry = cardEntry(h, target, run.id)
    h.closePanel(from, HISTORY)
    h.openChat(target, { ...(entry !== undefined && { entry }) })
  }

  const workersText = (run: Run, sub: number) => {
    const ws = run.workers.filter((w) => w.sub === sub)
    if (!ws.length) return 'Waiting'
    const kept = run.findings.filter((f) => f.sub === sub && f.verified).length
    return ws.some((w) => w.state === 'running') ? 'Researching…' : `${kept} checked finding${kept === 1 ? '' : 's'}`
  }

  const extension: Extension = {
    id: 'deep-research',
    name: 'Research',
    summary: 'Deep web research that ends in a cited report',
    docs: 'https://kothar.sh/docs/extensions/research/',
    description: 'Long, multi-source research that ends in a cited report. Subagents search and read the web; every claim in the report is backed by a quote Kothar found on its page.',
    enabledByDefault: true,
    // Its own model list in Settings → Models, which research workers run on unless Workers use says another. The id
    // predates declared roles: users' saved Searching lists are under it.
    // Podcast (or any extension providing 'podcast'): a Make podcast button on each report.
    optionalDependencies: ['podcast'],
    onDependencyChanged(_change, context) {
      context.host.refresh()
    },
    modelRoles: [{ id: 'searching', label: 'Searching', description: 'Research subagents, and subagents started to search.' }],
    prompts: [
      {
        id: 'chip',
        label: 'Put before your message while Research is on',
        text: CHIP_TEXT,
        where: 'message',
      },
      { id: PROMPT_IDS.plan, label: 'The planner’s instructions', text: TEXT.plan, where: 'background' },
      {
        id: PROMPT_IDS.workerIntro,
        label: 'A research subagent: who it is',
        text: TEXT.workerIntro,
        where: 'background',
        description: 'The question, its sub-question and the kinds of sources follow it.',
      },
      { id: PROMPT_IDS.workerHow, label: 'A research subagent: how to work', text: TEXT.workerHow, where: 'background' },
      {
        id: PROMPT_IDS.workerReply,
        label: 'A research subagent: how to reply',
        text: TEXT.workerReply,
        where: 'background',
        description: 'Kothar reads the <findings> block, so keep its shape.',
      },
      { id: PROMPT_IDS.review, label: 'The reviewer’s instructions (follow-up rounds)', text: TEXT.review, where: 'background' },
      { id: PROMPT_IDS.write, label: 'The report writer’s instructions', text: TEXT.write, where: 'background' },
    ],
    // Version 1 made Quick the default depth for new installs. An existing install with no depth saved keeps Standard,
    // the default it had (a new install starts at version 1, so it never migrates).
    settingsVersion: 1,
    migrateSettings(saved, from, where) {
      if (from >= 1 || where.spaceId !== undefined || 'depth' in saved) return saved
      return { ...saved, depth: 'standard' }
    },
    settings: [
      {
        key: 'depth',
        label: 'Default depth',
        description:
          'How far a new research digs unless you pick a depth. Quick: about 3 sub-questions, no follow-up.' +
          ' Standard: 4 to 6, one follow-up round. Thorough: 6 to 8, two follow-up rounds.',
        hint: `Deeper runs use more of your plan's limits (up to ${limitList('workers')} subagents).`,
        type: 'select',
        options: DEPTHS.map((d) => ({ value: d, label: d[0]!.toUpperCase() + d.slice(1) })),
        default: 'quick',
      },
      {
        key: 'askFirst',
        label: 'Ask before starting research',
        description: 'Show the plan and wait for Start before any subagent runs.',
        type: 'boolean',
        default: true,
      },
      {
        key: 'maxWorkers',
        label: 'Subagents per research',
        description: `How many subagents one research may start in all. Leave empty to use each depth's limit (${limitList('workers')}). A number lowers it for every depth and never raises it.`,
        type: 'number',
        default: 0,
        min: 1,
        max: DEPTH_LIMITS.thorough.workers,
        integer: true,
        empty: { value: 0, placeholder: 'Depth default' },
      },
      {
        key: 'maxSources',
        label: 'Sources per research',
        description: `How many web pages one research may read in all. Leave empty to use each depth's limit (${limitList('sources')}). A number lowers it for every depth and never raises it.`,
        type: 'number',
        default: 0,
        min: 1,
        max: DEPTH_LIMITS.thorough.sources,
        integer: true,
        empty: { value: 0, placeholder: 'Depth default' },
      },
      {
        key: 'workerRole',
        label: 'Subagents use',
        description: 'Which model list (Settings → Engines → Models) research subagents run on. With Plan off, Planning models falls back to Searching models.',
        type: 'select',
        options: [
          { value: 'searching', label: 'Searching models' },
          { value: 'workers', label: 'Subagent models' },
          { value: 'planning', label: 'Planning models (with Plan on)' },
          { value: 'chat', label: 'Chat models' },
        ],
        default: 'searching',
      },
      {
        key: 'showWorkers',
        label: 'Show research subagents’ reports in the chat',
        description: 'Each research subagent’s report shows in the chat, folded, like any subagent’s. Off: they work quietly and only the final research report shows.',
        type: 'boolean',
        default: false,
      },
    ],
    composerToggles: [
      {
        id: TOGGLE,
        label: 'Research',
        icon: 'search',
        hint: 'Deep research on your next message',
        activeHint: 'Your next message starts deep research',
        // Every chat the user types in, Home included (Home is the Home extension's own chat); not workers.
        shown: (chat) => !chat.worker,
      },
    ],
    tools: [
      {
        name: 'deep_research',
        description:
          'Researches a question in depth across many web sources and writes a cited report: plans sub-questions (the user ' +
          'may be asked to approve the plan), runs research subagents, checks every quote against its page, then saves the ' +
          'report (an artifact, a note or a file). Takes minutes, so it runs in the background: it returns at once with the ' +
          'run’s id, your turn can end and the user can keep talking, and when it’s over its summary and where the report ' +
          'is arrive in this chat as a report that wakes you, to tell the user. With wait: true it returns only once the ' +
          'report is written, for when you need it before you go on. Use it for questions that need many sources; not for ' +
          'quick lookups.',
        inputSchema: {
          type: 'object',
          properties: {
            question: { type: 'string', minLength: 1, maxLength: MAX_QUESTION, description: 'The question, as the user asked it' },
            depth: { type: 'string', enum: [...DEPTHS], description: 'quick, standard or thorough; the user’s default without it' },
            wait: { type: 'boolean', description: 'Wait for the report instead of having it arrive later; false by default' },
          },
          required: ['question'],
        },
        // Not to its own workers: research doesn't nest.
        offered: (caller) => !workers.has(caller.id),
        async run(input, { caller, values: v, host: h }) {
          const depth = DEPTHS.includes(input.depth as Depth) ? (input.depth as Depth) : undefined
          const spec = { chatId: caller.id, question: String(input.question ?? ''), ...(depth && { depth }) }
          // A worker waits: it reports and goes once its turn ends, so a report sent to it later would find no one.
          if (input.wait === true || caller.worker === true || h.chat(caller.id)?.worker === true) return start(h, { values: v }, { ...spec, waitOn: caller.id })
          // In the background: the plan, if asked for, waits in the run's card, since the turn that could show it on
          // the bar is about to end.
          const { run, outcome } = begin(h, { values: v }, { ...spec, background: true })
          void outcome.then(
            (o) => deliver(h, o, run),
            (error) => deliver(h, { status: 'failed', question: run.question, error: error instanceof Error ? error.message : String(error), run: run.id }, run),
          )
          const askFirst = settingsOf({ values: v }).askFirst
          return {
            status: 'started',
            run: run.id,
            question: run.question,
            note: [
              'Research started; the report will arrive in this chat when it’s done, as a report that wakes you. Tell the user',
              'it started and end your turn; don’t wait for it or research it yourself.',
              ...(askFirst ? ['Its plan waits for the user’s Start in its card in the chat: say so.'] : []),
            ].join(' '),
          }
        },
      },
    ],
    // With the chip on, a message the user sends asks the agent to research it with the tool.
    transformMessage(text, chat, { host: h }) {
      if (chat.worker || !text.trim() || workers.has(chat.id)) return text
      // A message sent while a plan waits on this chat is about that plan, not a new question.
      if (research?.awaitingOn(chat.id)) return text
      let on = false
      try {
        on = h.toggled(chat.id, TOGGLE)
      } catch {
        return text
      }
      if (!on) return text
      const header = typeof h.prompt === 'function' ? h.prompt('chip') : CHIP_TEXT
      return [header, '', text].join('\n')
    },
    onStart(context) {
      values = context.values
      const engine = ensure(context.host)
      for (const spaceId of store!.spaces()) {
        for (const run of store!.list(spaceId)) {
          if (!ACTIVE.includes(run.phase)) continue
          // A run Kothar quit in the middle of ends now, partial; one the agent didn't wait for reports it, since no
          // tool call is left to return it.
          void engine.recover(run).then(
            (outcome) => outcome && run.background && deliver(context.host, outcome, run),
            () => undefined,
          )
        }
      }
    },
    onSettingsChanged(_changed, context) {
      values = context.values
    },
    onStop() {
      for (const run of research?.liveRuns() ?? []) research?.stop(run.id, 'The Research extension was turned off.')
    },
    onTurnCompleted(turn: TurnSummary) {
      const waiting = workers.get(turn.chat.id)
      if (!waiting) return
      workers.delete(turn.chat.id)
      waiting.resolve({ reply: turn.text, ...(turn.error && { error: turn.error }) })
    },
    onChatRemoved(chat) {
      const waiting = workers.get(chat.id)
      if (waiting) {
        workers.delete(chat.id)
        waiting.resolve({ reply: '', error: 'The subagent was removed' })
      }
      docked.delete(chat.id)
      popupDepth.delete(chat.id)
      shelves.delete(chat.id)
    },
    onSpaceRemoved(space, context) {
      ensure(context.host)
      for (const run of research!.liveRuns()) if (run.spaceId === space.id) research!.stop(run.id, 'Its space was deleted.')
      store!.removeSpace(space.id)
    },
    onWaitAction(chat, answer, context) {
      ensure(context.host)
      // The answer is about the plan this chat's bar asks about, never another one waiting in the chat.
      const run = research!.barOn(chat.id)
      if (!run || !('button' in answer)) return
      if (answer.button === 'start') research!.decide(run.id, { start: true, by: 'bar' })
      else if (answer.button === 'cancel') research!.decide(run.id, { start: false })
      else if (answer.button === 'edit') {
        // The plan opens for editing in the run's card, in the chat.
        editing.add(run.id)
        context.host.refresh(chat.id)
      }
    },
    noteViews: [
      {
        id: CARD,
        render(key, chat, context) {
          ensure(context.host)
          const run = store!.read(spaceOf(context.host, chat.id), key)
          if (!run) return { type: 'text', text: 'This research was deleted.', tone: 'muted', small: true }
          return cardView(run)
        },
        onAction(action, key, chat, context) {
          const h = context.host
          ensure(h)
          const spaceId = spaceOf(h, chat.id)
          const run = store!.read(spaceId, key)
          if (!run) return
          switch (action.name) {
            case 'stop':
              research!.stop(run.id)
              return
            case 'start':
              editing.delete(run.id)
              research!.decide(run.id, { start: true })
              return
            case 'edit':
              editing.add(run.id)
              return
            case 'edit-done':
              editing.delete(run.id)
              return
            case 'cancel':
              editing.delete(run.id)
              research!.decide(run.id, { start: false })
              return
            case 'start-edited': {
              const subs = (action.value as { subs?: unknown } | null)?.subs
              const plan = planFromText(typeof subs === 'string' ? subs : '', run.plan?.sources)
              if (!plan) throw new Error('Give at least one sub-question')
              editing.delete(run.id)
              research!.decide(run.id, { start: true, plan })
              return
            }
            case 'report':
            case 'evidence':
              openReport(h, chat.id, { space: run.spaceId, run: run.id, evidence: action.name === 'evidence' })
              return
            case 'delete':
              deleteRun(h, chat.id, spaceId, run.id)
              return
            case 'again': {
              const next = runAgain(h, context, { space: run.spaceId, run: run.id })
              const entry = cardEntry(h, chat.id, next.run)
              if (entry !== undefined) h.openChat(chat.id, { entry })
              return
            }
          }
        },
      },
    ],
    panels: [
      {
        id: REPORT,
        title: 'Research',
        icon: 'file',
        placement: 'dock',
        // Opened from a run's card or from Research, not a tab of its own.
        tab: false,
        render(chat, context) {
          ensure(context.host)
          const shown = docked.get(spaceOf(context.host, chat.id))
          const run = shown && store!.read(shown.space, shown.run)
          if (!run) return { type: 'empty', text: 'Open a finished research from its card in the chat or from Research to read its report.' }
          return reportView(run, shown.evidence, metaOf(context.host, run))
        },
        onAction(action, chat, context) {
          ensure(context.host)
          const shown = docked.get(spaceOf(context.host, chat.id))
          if (action.name === 'podcast') makePodcast(context.host, action.value)
          if (shown && (action.name === 'report' || action.name === 'evidence') && action.value === shown.run) shown.evidence = action.name === 'evidence'
        },
      },
      {
        // This space's research or every space's, with the report being read beside the list: from the launcher or ⌘⇧D.
        id: HISTORY,
        title: 'Research',
        icon: 'search',
        placement: 'popup',
        launcher: true,
        shortcut: 'Mod+Shift+D',
        render(chat, context) {
          ensure(context.host)
          return historyView(context.host, spaceOf(context.host, chat.id), settingsOf(context))
        },
        // From its launcher or keys: the list, this space's first, not the report read last.
        onOpen(chat, context) {
          const spaceId = spaceOf(context.host, chat.id)
          shelves.delete(spaceId)
          popupDepth.delete(spaceId)
        },
        onAction(action, chat, context) {
          const h = context.host
          ensure(h)
          const spaceId = spaceOf(h, chat.id)
          const shelf = shelfOf(h, spaceId)
          const ref = action.value as { space?: unknown; run?: unknown } | null
          const at = typeof ref?.space === 'string' && typeof ref.run === 'string' ? { space: ref.space, run: ref.run } : undefined
          switch (action.name) {
            case 'search':
              shelf.query = typeof action.value === 'string' ? action.value : ''
              return
            case 'sort-folders':
              saveOrder(h, 'folders', FOLDER_SORTS, action.value)
              return
            case 'sort-runs':
              saveOrder(h, 'runs', RUN_SORTS, action.value)
              return
            // Up to All (no value), or into a space's folder; 'here' is the older All spaces / This space switch.
            case 'folder':
            case 'here': {
              const id = action.name === 'here' ? (action.value === 'here' ? spaceId : null) : action.value
              if (typeof id === 'string' && h.chat(id) && (isSpace(h, id) || store!.all().some((r) => r.spaceId === id))) shelf.folder = id
              else delete shelf.folder
              shelf.query = ''
              return
            }
            case 'compose':
              // Each new research starts at Settings' depth, as the message box's chip and the agent's tool do.
              popupDepth.delete(spaceId)
              shelf.composing = true
              return
            case 'back':
              shelf.composing = false
              shelf.picked = false
              return
            case 'read':
              if (!at) return
              shelf.read = { ...at, evidence: false }
              shelf.picked = true
              shelf.composing = false
              return
            case 'report':
            case 'evidence':
              if (shelf.read && action.value === shelf.read.run) shelf.read.evidence = action.name === 'evidence'
              else if (typeof action.value === 'string') {
                const run = store!.all().find((r) => r.id === action.value && r.report)
                if (run) shelf.read = { space: run.spaceId, run: run.id, evidence: action.name === 'evidence' }
              }
              return
            case 'podcast': {
              // The popup closes so the episode's card shows, in the run's space.
              const run = makePodcast(h, action.value)
              h.closePanel(chat.id, HISTORY)
              if (run.spaceId !== spaceId) h.openChat(run.spaceId)
              return
            }
            case 'beside':
              if (!at) return
              shelf.picked = false
              h.closePanel(chat.id, HISTORY)
              openReport(h, chat.id, { ...at, evidence: shelf.read?.space === at.space && shelf.read.run === at.run && shelf.read.evidence })
              return
            case 'open':
              if (!at) return
              return openRun(h, chat.id, at)
            case 'stop':
              if (at) research!.stop(at.run)
              return
            case 'again': {
              if (!at) return
              const next = runAgain(h, context, at)
              return openRun(h, chat.id, next)
            }
            case 'depth':
              if (DEPTHS.includes(action.value as Depth)) popupDepth.set(spaceId, action.value as Depth)
              return
            case 'start-new': {
              const question = (action.value as { question?: unknown } | null)?.question
              if (typeof question !== 'string' || !question.trim()) throw new Error('Type a question to research')
              const depth = popupDepth.get(spaceId) ?? settingsOf(context).depth
              // In the background: the run's card in the space's chat shows the plan, if asked for, then its progress.
              void start(h, context, { chatId: spaceId, question, depth, byYou: true }).catch((error) => h.error(error instanceof Error ? error.message : String(error)))
              shelf.composing = false
              popupDepth.delete(spaceId)
              h.closePanel(chat.id, HISTORY)
              return
            }
          }
        },
      },
    ],
  }
  return extension
}

/** The context an extension hook gets, for tests that drive the extension directly. */
export type DeepResearchContext = ExtensionContext

export default createDeepResearchExtension()
