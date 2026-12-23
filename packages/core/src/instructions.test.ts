import { describe, expect, it } from 'vitest'
import { BROWSER_LAUNCH_RULES, buildInstructions, CHECKOUT_RULES, contextTextOf, FILE_RULES, FOLDER_RULES, type InstructionParts, instructionSections, NO_COMMITS_RULES, PROCESS_RULES, WRITE_RULES } from './instructions.ts'
import type { ContextItem } from './shared.ts'

// The core rules every session gets: showing files and stopping processes.
const ALWAYS = `${FILE_RULES}\n\n${PROCESS_RULES}`

const item = (section: ContextItem['section'], path: string, text: string, more: Partial<ContextItem> = {}): ContextItem => ({
  section,
  path,
  from: 'chat',
  text,
  ...more,
})

const EMPTY: InstructionParts = { checkouts: [], folders: [], extensions: [], memory: [], items: [] }

describe('buildInstructions', () => {
  it('joins every part in order: role, rules, extensions, memory, setup, context items', () => {
    const instructions = buildInstructions({
      role: 'ROLE',
      workDir: '/work/space',
      checkouts: [
        { folder: '/code/a', path: '/work/space/a', branch: 'space/a' },
        { folder: '/code/b', path: '/work/space/b', branch: 'space/b' },
      ],
      folders: [
        { path: '/docs', mode: 'edit' },
        { path: '/ref', mode: 'readOnly' },
        { path: '/garage/x', mode: 'readOnly', blocked: "inside Kothar's main folder (~/garage)" },
      ],
      extensions: ['EXTENSION ONE', 'EXTENSION TWO'],
      workers: 'WORKERS',
      memory: ['MEMORY'],
      parentView: 'PARENT VIEW',
      items: [item('agents', '/garage/AGENTS.md', 'GLOBAL\n'), item('files', '/code/a/notes.md', 'FILE\n\n')],
    })
    expect(instructions.split('\n\n')).toEqual([
      'ROLE',
      `${WRITE_RULES}\nYour work folder: /work/space`,
      `${CHECKOUT_RULES}\n- /code/a: /work/space/a (branch space/a)\n- /code/b: /work/space/b (branch space/b)`,
      `${FOLDER_RULES}\n- /docs: Edit in place. Write in it directly.\n- /ref: Read only.\n` +
        "- /garage/x: Read only: inside Kothar's main folder (~/garage).",
      FILE_RULES,
      PROCESS_RULES,
      BROWSER_LAUNCH_RULES,
      'EXTENSION ONE',
      'EXTENSION TWO',
      'WORKERS',
      'MEMORY',
      "Your parent chat's memory when it started you:",
      'PARENT VIEW',
      'GLOBAL',
      '<file path="/code/a/notes.md">\nFILE\n</file>',
    ])
  })

  it('names the git folders with no commits yet, before their folder modes', () => {
    const instructions = buildInstructions({
      ...EMPTY,
      folders: [
        { path: '/new', mode: 'edit', unborn: true },
        { path: '/docs', mode: 'readOnly' },
      ],
    })
    expect(instructions.split('\n\n')).toEqual([
      `${NO_COMMITS_RULES}\n- /new`,
      `${FOLDER_RULES}\n- /new: Edit in place. Write in it directly.\n- /docs: Read only.`,
      FILE_RULES,
      PROCESS_RULES,
    ])
  })

  it('leaves out what is absent', () => {
    expect(buildInstructions(EMPTY)).toBe(ALWAYS)
    expect(buildInstructions({ ...EMPTY, role: '', parentView: '' })).toBe(ALWAYS)
    expect(buildInstructions({ ...EMPTY, items: [item('agents', '/c/AGENTS.md', 'RULES')] })).toBe(`${ALWAYS}\n\nRULES`)
  })

  it("puts extensions' context blocks after the last AGENTS.md (or before every item), labelled and counted as they say", () => {
    const block = (title: string, place: 'before-agents' | 'after-agents' = 'after-agents', counted: 'context' | 'own' = 'context') => ({
      extension: 'x',
      title,
      text: title.toUpperCase(),
      place,
      counted,
    })
    const items = [item('agents', '/g/AGENTS.md', 'GLOBAL'), item('agents', '/c/AGENTS.md', 'RULES'), item('files', '/c/a.md', 'FILE')]
    const parts = { ...EMPTY, items, blocks: [block('Pinned'), block('Learned', 'after-agents', 'own'), block('First', 'before-agents')] }
    expect(buildInstructions(parts).split('\n\n').slice(2)).toEqual(['FIRST', 'GLOBAL', 'RULES', 'PINNED', 'LEARNED', '<file path="/c/a.md">\nFILE\n</file>'])
    // (slice(2): past the file and process rules every session gets.)
    // With no instructions file on, after-agents blocks go before every item.
    expect(buildInstructions({ ...parts, items: [items[2]!] }).split('\n\n').slice(2)).toEqual(['FIRST', 'PINNED', 'LEARNED', '<file path="/c/a.md">\nFILE\n</file>'])
    const sections = instructionSections(parts).filter((section) => section.block)
    expect(sections.map(({ label, extension, block }) => [label, extension, block!.counted])).toEqual([
      ['First', 'x', 'context'],
      ['Pinned', 'x', 'context'],
      ['Learned', 'x', 'own'],
    ])
  })

  it('keeps the workers instructions even when empty, as before', () => {
    expect(buildInstructions({ ...EMPTY, workers: '', memory: ['MEMORY'] })).toBe(`${ALWAYS}\n\n\n\nMEMORY`)
  })

  it('tells every session, with Kothar tools or not, to link the files it makes and show its images', () => {
    expect(FILE_RULES).toContain('[name](</absolute/path>)')
    expect(FILE_RULES).toContain('![caption](</absolute/path.png>)')
    expect(FILE_RULES).toContain('in your folders')
    expect(buildInstructions(EMPTY)).toContain(FILE_RULES)
    const withTools = buildInstructions({ ...EMPTY, toolbox: 'TOOLBOX' }).split('\n\n')
    expect(withTools).toEqual([FILE_RULES, PROCESS_RULES, 'TOOLBOX'])
  })

  it('tells every session, lead, subagent or Home, never to stop processes by name', () => {
    for (const word of ['pkill', 'killall', 'pgrep | xargs kill', 'PID', 'stop_process', 'leave the process running']) {
      expect(PROCESS_RULES).toContain(word)
    }
    for (const parts of [EMPTY, { ...EMPTY, worker: true }, { ...EMPTY, role: 'ROLE' }]) {
      expect(instructionSections(parts).find((s) => s.text === PROCESS_RULES)?.label).toBe('Stopping processes')
    }
  })
})

describe('contextTextOf', () => {
  it('skips blank items, notes binary files and tags pasted files', () => {
    expect(
      contextTextOf([
        item('agents', '/c/AGENTS.md', '  RULES  '),
        item('files', '/c/blank.md', '  \n'),
        item('files', '/c/logo.png', '', { binary: true }),
      ]),
    ).toEqual([
      'RULES',
      "The file /c/logo.png is not text, so it isn't pasted here. Open it with your tools when you need it.",
    ])
  })
})
