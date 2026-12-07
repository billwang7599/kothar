// Podcast: turns something long to read, such as a research report, into a short episode two hosts talk through,
// recorded on this computer and played inside Kothar.
//
// Another extension hands it a source through the 'podcast' capability (PodcastApi.make): Research does, with a Make
// podcast button on each report. The user's own engine writes the script in one model call (host.complete), a voice on
// this computer reads it (voices.ts), and the episode is saved with its space: chatStorage(<space id>)/podcast/<id>.json
// for its record and script, and <id>.m4a beside it for the sound. A card in the space's chat shows its progress, then
// opens the player beside the chat; a notification says when it's ready. Episodes are made one at a time.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatDetail, Extension, ExtensionContext, ExtensionHost, ExtensionStorage, ExtensionView } from '@kothar/extension-api'
import { join as joinPcm, readWav, seconds, writeWav } from './audio.ts'
import { length, playerPage } from './player.ts'
import { type Script, SCRIPT_PROMPT, SCRIPT_SCHEMA, parseScript, pieces, scriptRequest, spoken, transcript } from './script.ts'
import { createVoices, encode, VoiceUnavailable, type SpeakJob, type Voices, type VoiceProgress } from './voices.ts'

export type PodcastSource = { kind: 'research' | 'note'; ref?: string }
export type PodcastRequest = { chatId: string; title: string; text: string; source?: PodcastSource }
// What the extension shares under the 'podcast' capability: start an episode of text in chatId's space. It returns at
// once; the card in the space's chat follows it.
export type PodcastApi = { make(request: PodcastRequest): { id: string } }

type Phase = 'waiting' | 'writing' | 'installing' | 'downloading' | 'speaking' | 'saving' | 'ready' | 'failed' | 'stopped'
const ACTIVE: readonly Phase[] = ['waiting', 'writing', 'installing', 'downloading', 'speaking', 'saving']

export type Episode = {
  id: string
  spaceId: string
  title: string
  source?: PodcastSource
  createdAt: string
  phase: Phase
  // 0 to 1, while downloading or speaking.
  progress?: number
  voice?: 'natural' | 'mac'
  // Why the Mac's voices read it when natural voices are on.
  fallback?: string
  script?: Script
  audio?: string
  mime?: string
  seconds?: number
  error?: string
}

const DIR = 'podcast'
const CARD = 'episode'
const PLAYER = 'player'
const RATE = 24_000
// Pauses between turns and between pieces of one long turn, in seconds.
const TURN_PAUSE = 0.35
const PIECE_PAUSE = 0.12
const SCRIPT_TIMEOUT_MS = 5 * 60_000

const HEADPHONES = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 11V8.5a5.5 5.5 0 0 1 11 0V11"/><rect x="2.5" y="9.5" width="3" height="4.5" rx="1"/><rect x="10.5" y="9.5" width="3" height="4.5" rx="1"/></svg>`

export type PodcastOptions = {
  // The voices (tests give fakes); the real ones by default.
  voices?: (host: ExtensionHost, dir: string) => Voices
  // How the joined WAV is squeezed (tests leave it WAV).
  encode?: (host: ExtensionHost, wav: string, m4a: string) => Promise<'m4a' | 'wav'>
}

export function createPodcastExtension(options: PodcastOptions = {}): Extension {
  const live = new Map<string, AbortController>()
  // Deleted while being made: whatever the run still does saves nothing.
  const deleted = new Set<string>()
  // The episode each space's player shows.
  const playing = new Map<string, string>()
  let queue: Promise<void> = Promise.resolve()
  let voices: Voices | undefined
  let lastDraw = 0
  // The extension's settings as last given to a hook: the capability's make has no context of its own to read them from.
  let natural = true
  const remember = (context: ExtensionContext) => (natural = context.values.naturalVoices !== false)

  const spaceOf = (h: ExtensionHost, chatId: string) => h.space(chatId)?.id ?? chatId
  const storeOf = (h: ExtensionHost, spaceId: string): ExtensionStorage => h.chatStorage(spaceId)
  const folderOf = (h: ExtensionHost, spaceId: string) => join(storeOf(h, spaceId).dir, DIR)

  const read = (h: ExtensionHost, spaceId: string, id: string): Episode | undefined => {
    if (!/^[a-z0-9-]+$/.test(id)) return undefined
    const text = storeOf(h, spaceId).read(`${DIR}/${id}.json`)
    if (!text) return undefined
    const episode = JSON.parse(text) as Episode
    // Cut off by a quit or a crash: nothing runs it any more.
    if (ACTIVE.includes(episode.phase) && !live.has(id)) return { ...episode, phase: 'stopped', error: 'Stopped when Kothar quit' }
    return episode
  }
  const save = (h: ExtensionHost, episode: Episode) => storeOf(h, episode.spaceId).write(`${DIR}/${episode.id}.json`, JSON.stringify(episode, null, 2))
  const list = (h: ExtensionHost, spaceId: string): Episode[] =>
    storeOf(h, spaceId)
      .list(DIR)
      .filter((f) => f.name.endsWith('.json'))
      .map((f) => read(h, spaceId, f.name.slice(0, -5)))
      .filter((e): e is Episode => e !== undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  // Progress draws at most twice a second; a change of phase draws at once.
  const draw = (h: ExtensionHost, spaceId: string, force = false) => {
    const now = h.now().getTime()
    if (!force && now - lastDraw < 500) return
    lastDraw = now
    h.refresh(spaceId)
  }

  const update = (h: ExtensionHost, episode: Episode, change: Partial<Episode>, force = true) => {
    if (deleted.has(episode.id)) return
    Object.assign(episode, change)
    save(h, episode)
    draw(h, episode.spaceId, force)
  }

  const removeEpisode = (h: ExtensionHost, spaceId: string, id: string) => {
    if (live.has(id)) deleted.add(id)
    live.get(id)?.abort()
    const store = storeOf(h, spaceId)
    for (const f of store.list(DIR)) if (f.name.startsWith(`${id}.`)) store.remove(`${DIR}/${f.name}`)
    rmSync(join(folderOf(h, spaceId), `${id}.parts`), { recursive: true, force: true })
    if (playing.get(spaceId) === id) playing.delete(spaceId)
  }

  // Writes the script, records it and saves the episode. Runs in the queue, one episode at a time.
  const produce = async (context: ExtensionContext, episode: Episode, signal: AbortSignal) => {
    const h = context.host
    const folder = folderOf(h, episode.spaceId)
    const source = storeOf(h, episode.spaceId).read(`${DIR}/${episode.id}.source.md`) ?? ''

    if (!episode.script) {
      update(h, episode, { phase: 'writing', progress: undefined })
      const reply = await h.complete({
        system: h.prompt('script'),
        prompt: scriptRequest(episode.title, source),
        schema: SCRIPT_SCHEMA,
        timeoutMs: SCRIPT_TIMEOUT_MS,
        chatId: episode.spaceId,
      })
      if (signal.aborted) throw new Error('Stopped')
      update(h, episode, { script: parseScript(reply, episode.title) })
    }

    // Each turn in pieces a voice reads well; the parts go in a folder of their own until they're joined.
    const parts = join(folder, `${episode.id}.parts`)
    rmSync(parts, { recursive: true, force: true })
    mkdirSync(parts, { recursive: true })
    const jobs: (SpeakJob & { pause: number })[] = []
    for (const line of episode.script!.lines) {
      const cut = pieces(spoken(line.text))
      cut.forEach((text, i) => jobs.push({ text, host: line.host, out: join(parts, `${jobs.length}.wav`), pause: i === cut.length - 1 ? TURN_PAUSE : PIECE_PAUSE }))
    }

    voices ??= (options.voices ?? createVoices)(h, h.storage.dir)
    const report = (p: VoiceProgress) => {
      const phase = p.phase === 'install' ? 'installing' : p.phase === 'download' ? 'downloading' : 'speaking'
      update(h, episode, { phase, progress: p.progress }, phase !== episode.phase)
    }
    update(h, episode, { phase: 'speaking', progress: 0, voice: natural ? 'natural' : 'mac', fallback: undefined })
    try {
      await (natural ? voices.natural : voices.mac).speak(jobs, report, signal)
    } catch (error) {
      if (!natural || !(error instanceof VoiceUnavailable)) throw error
      // Natural voices can't be set up here at all: the Mac's read it instead, and the card says why.
      update(h, episode, { phase: 'speaking', progress: 0, voice: 'mac', fallback: error.message })
      await voices.mac.speak(jobs, report, signal)
    }
    if (signal.aborted) throw new Error('Stopped')

    update(h, episode, { phase: 'saving', progress: undefined })
    const pcm = joinPcm(
      jobs.map((j) => ({ pcm: readWav(readFileSync(j.out)), pauseAfter: j.pause })),
      RATE,
    )
    const wav = join(folder, `${episode.id}.wav`)
    writeFileSync(wav, writeWav(pcm))
    const kind = await (options.encode ?? encode)(h, wav, join(folder, `${episode.id}.m4a`))
    if (kind === 'm4a') rmSync(wav, { force: true })
    rmSync(parts, { recursive: true, force: true })
    update(h, episode, { phase: 'ready', audio: `${episode.id}.${kind}`, mime: kind === 'm4a' ? 'audio/mp4' : 'audio/wav', seconds: seconds(pcm), progress: undefined })
    h.notify({ chatId: episode.spaceId, title: 'Podcast ready', body: episode.title })
  }

  const enqueue = (context: ExtensionContext, episode: Episode) => {
    const controller = new AbortController()
    live.set(episode.id, controller)
    update(context.host, episode, { phase: 'waiting', error: undefined, progress: undefined })
    queue = queue.then(async () => {
      if (controller.signal.aborted) return
      try {
        await produce(context, episode, controller.signal)
      } catch (error) {
        const stopped = controller.signal.aborted
        rmSync(join(folderOf(context.host, episode.spaceId), `${episode.id}.parts`), { recursive: true, force: true })
        update(context.host, episode, stopped ? { phase: 'stopped', error: undefined } : { phase: 'failed', error: error instanceof Error ? error.message : String(error) })
      } finally {
        live.delete(episode.id)
        deleted.delete(episode.id)
      }
    })
  }

  const make = (context: ExtensionContext, request: PodcastRequest): { id: string } => {
    const h = context.host
    if (!request.text.trim()) throw new Error('There’s nothing to make a podcast of')
    const spaceId = spaceOf(h, request.chatId)
    if (!h.chat(spaceId)) throw new Error('That space is gone')
    const id = `${h.now().getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const title = request.title.trim().slice(0, 120) || 'Podcast'
    const episode: Episode = { id, spaceId, title, ...(request.source && { source: request.source }), createdAt: h.now().toISOString(), phase: 'waiting' }
    mkdirSync(folderOf(h, spaceId), { recursive: true })
    storeOf(h, spaceId).write(`${DIR}/${id}.source.md`, request.text)
    save(h, episode)
    h.note(spaceId, `Podcast: ${title}`, { view: { id: CARD, key: id } })
    enqueue(context, episode)
    return { id }
  }

  // What the card says while an episode is being made.
  const statusOf = (episode: Episode): string => {
    const pct = episode.progress === undefined ? '' : ` ${Math.round(episode.progress * 100)}%`
    switch (episode.phase) {
      case 'waiting':
        return 'Waiting for the episode before it'
      case 'writing':
        return 'Writing the script…'
      case 'installing':
        return 'Setting up the voices, the first time only…'
      case 'downloading':
        return `Downloading the voices, the first time only…${pct}`
      case 'speaking':
        return `Recording…${pct}`
      case 'saving':
        return 'Saving…'
      default:
        return ''
    }
  }
  const voiceName = (episode: Episode) => (episode.voice === 'mac' ? 'Mac voices' : 'Natural voices')

  const cardView = (episode: Episode): ExtensionView => {
    const title: ExtensionView = { type: 'text', text: episode.title }
    if (ACTIVE.includes(episode.phase)) {
      return {
        type: 'row',
        justify: 'between',
        children: [
          { type: 'stack', gap: 'tight', children: [title, { type: 'text', text: statusOf(episode), tone: 'muted', small: true }] },
          { type: 'button', label: 'Stop', variant: 'ghost', action: { name: 'stop' } },
        ],
      }
    }
    const remove: ExtensionView = {
      type: 'menu',
      label: `More for ${episode.title}`,
      items: [{ label: 'Delete', action: { name: 'delete' }, danger: true, confirm: { text: 'Delete this episode?', body: 'Its sound and script are deleted.', ok: 'Delete', danger: true } }],
    }
    if (episode.phase === 'ready') {
      const detail = [`${length(episode.seconds ?? 0)}`, voiceName(episode), ...(episode.fallback ? [episode.fallback] : [])].join(' · ')
      return {
        type: 'row',
        justify: 'between',
        children: [
          { type: 'stack', gap: 'tight', children: [title, { type: 'text', text: detail, tone: 'muted', small: true }] },
          { type: 'row', justify: 'end', children: [{ type: 'button', label: 'Play', variant: 'primary', action: { name: 'play' } }, remove] },
        ],
      }
    }
    const why = episode.phase === 'stopped' ? (episode.error ?? 'Stopped') : `Didn’t finish: ${episode.error ?? 'something went wrong'}`
    return {
      type: 'row',
      justify: 'between',
      children: [
        { type: 'stack', gap: 'tight', children: [title, { type: 'text', text: why, tone: episode.phase === 'failed' ? 'error' : 'muted', small: true }] },
        { type: 'row', justify: 'end', children: [{ type: 'button', label: 'Try again', action: { name: 'again' } }, remove] },
      ],
    }
  }

  const playerView = (h: ExtensionHost, spaceId: string): ExtensionView => {
    const id = playing.get(spaceId)
    const episode = id ? read(h, spaceId, id) : undefined
    if (!episode || episode.phase !== 'ready' || !episode.audio) {
      const ready = list(h, spaceId).filter((e) => e.phase === 'ready')
      if (!ready.length) return { type: 'empty', title: 'No episodes yet', text: 'Open a research report and pick Make podcast.' }
      return {
        type: 'list',
        label: 'Episodes',
        items: ready.map((e) => ({ key: e.id, label: e.title, detail: length(e.seconds ?? 0), action: { name: 'open', value: e.id } })),
      }
    }
    const file = join(folderOf(h, spaceId), episode.audio)
    if (!existsSync(file)) return { type: 'empty', text: 'This episode’s sound file is missing.' }
    const base64 = readFileSync(file).toString('base64')
    const others = list(h, spaceId).filter((e) => e.phase === 'ready' && e.id !== episode.id)
    return {
      type: 'stack',
      gap: 'relaxed',
      children: [
        { type: 'stack', gap: 'tight', children: [{ type: 'heading', text: episode.title }, { type: 'text', text: `${length(episode.seconds ?? 0)} · ${voiceName(episode)}`, tone: 'muted', small: true }] },
        { type: 'html', html: playerPage({ mime: episode.mime ?? 'audio/mp4', base64, title: episode.title, seconds: episode.seconds ?? 0 }), label: `Player for ${episode.title}`, height: 64, theme: true },
        ...(episode.script ? [{ type: 'section' as const, title: 'Transcript', open: true, children: [{ type: 'markdown' as const, text: transcript(episode.script) }] }] : []),
        ...(others.length
          ? [
              {
                type: 'section' as const,
                title: 'Other episodes',
                open: false,
                children: [{ type: 'list' as const, label: 'Other episodes', items: others.map((e) => ({ key: e.id, label: e.title, detail: length(e.seconds ?? 0), action: { name: 'open', value: e.id } })) }],
              },
            ]
          : []),
      ],
    }
  }

  const play = (h: ExtensionHost, chat: ChatDetail, id: string) => {
    const spaceId = spaceOf(h, chat.id)
    playing.set(spaceId, id)
    h.showPanel(chat.id, PLAYER)
    h.refresh(chat.id)
  }

  // Disk the natural voices take (code and model), for Settings.
  const sizeOf = (path: string): number => {
    let total = 0
    const walk = (p: string) => {
      for (const name of readdirSync(p)) {
        const full = join(p, name)
        const s = statSync(full, { throwIfNoEntry: false })
        if (!s) continue
        if (s.isDirectory()) walk(full)
        else total += s.size
      }
    }
    if (existsSync(path)) walk(path)
    return total
  }

  const extension: Extension = {
    id: 'podcast',
    name: 'Podcast',
    summary: 'Listen to a research report as a short podcast',
    docs: 'https://kothar.sh/docs/extensions/podcast/',
    description:
      'Turns a research report into a short podcast of two hosts talking it through, made on this computer: your own engine writes the script and a voice on your Mac reads it. Make one with Make podcast on a report; it plays beside the chat, with its transcript.',
    enabledByDefault: false,
    icons: { headphones: HEADPHONES },
    provides: ['podcast'],
    settings: [
      {
        key: 'naturalVoices',
        type: 'boolean',
        label: 'Natural voices',
        default: true,
        description: 'Kokoro, a free voice model that runs on your Mac: about 330 MB, downloaded the first time. Off, the Mac’s own voices read it, with no download.',
        hint: 'Natural voices need Node.js’s npm to install. Without it, the Mac’s voices read it instead.',
      },
    ],
    prompts: [{ id: 'script', label: 'How episodes are written', text: SCRIPT_PROMPT, where: 'background' }],
    settingsView: {
      render(context) {
        const size = sizeOf(join(context.host.storage.dir, 'kokoro'))
        if (!size) return { type: 'text', text: 'Natural voices aren’t downloaded yet.', tone: 'muted', small: true }
        return {
          type: 'row',
          justify: 'between',
          children: [
            { type: 'text', text: `Natural voices take ${Math.round(size / 1_000_000)} MB on this Mac.`, tone: 'muted', small: true },
            {
              type: 'button',
              label: 'Delete',
              variant: 'ghost',
              action: { name: 'delete-voices' },
              confirm: { text: 'Delete the natural voices?', body: 'They download again the next time an episode needs them.', ok: 'Delete', danger: true },
            },
          ],
        }
      },
      onAction(action, context) {
        if (action.name !== 'delete-voices') return
        if (live.size) throw new Error('Wait for the episode being made to finish')
        rmSync(join(context.host.storage.dir, 'kokoro'), { recursive: true, force: true })
        context.host.refresh()
      },
    },
    onSettingsChanged(_change, context) {
      remember(context)
    },
    onStart(context) {
      remember(context)
      context.host.provide('podcast', { make: (request: PodcastRequest) => make(context, request) } satisfies PodcastApi)
    },
    onStop() {
      for (const controller of live.values()) controller.abort()
    },
    noteViews: [
      {
        id: CARD,
        render(key, chat, context) {
          const episode = read(context.host, spaceOf(context.host, chat.id), key)
          if (!episode) return { type: 'text', text: 'This episode was deleted.', tone: 'muted', small: true }
          return cardView(episode)
        },
        onAction(action, key, chat, context) {
          remember(context)
          const h = context.host
          const spaceId = spaceOf(h, chat.id)
          const episode = read(h, spaceId, key)
          if (!episode) return
          switch (action.name) {
            case 'play':
              return play(h, chat, key)
            case 'stop':
              live.get(key)?.abort()
              return
            case 'again':
              if (!live.has(key)) enqueue(context, { ...episode, error: undefined })
              return
            case 'delete':
              return removeEpisode(h, spaceId, key)
          }
        },
      },
    ],
    panels: [
      {
        id: PLAYER,
        title: 'Podcast',
        icon: 'headphones',
        placement: 'dock',
        // Opened from an episode's card, not a tab of its own.
        tab: false,
        render(chat, context) {
          return playerView(context.host, spaceOf(context.host, chat.id))
        },
        onAction(action, chat, context) {
          if (action.name === 'open' && typeof action.value === 'string') playing.set(spaceOf(context.host, chat.id), action.value)
        },
      },
    ],
  }
  return extension
}

export default createPodcastExtension()
