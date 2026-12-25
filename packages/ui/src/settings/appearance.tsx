// Settings → Appearance: the theme and how things show. It has no Advanced part: everything here is one short list.
// These live in this window, not the garage.
import type { ExtensionInfo } from '@kothar/core/shared'
import { useState } from 'react'
import { Button, CHAT_NOUN, Select, Switch, type SelectOption } from '../controls.tsx'
import { fetchInstalledFonts } from '../connection.ts'
import {
  defaultFontSize,
  familyOf,
  familyValue,
  FONT_CHOICES,
  fontStack,
  loadInstalledFonts,
  nearestWeight,
  setFonts,
  SIZE_CHOICES,
  SIZE_RANGE,
  useFonts,
  useInstalledFonts,
  WEIGHT_CHOICES,
  weightsFor,
} from '../fonts.ts'
import { COLUMN_PX, COLUMN_SHIFT_STEPS, COLUMN_STOPS, previewColumnPx, setColumnPx, useColumnPx } from '../layout.ts'
import { Slider } from '../slider.tsx'
import { ALWAYS_SHOWN, iconShown, showAllIcons, showIcon, useIconChoices, useKnownIcons } from '../icon-visibility.ts'
import { PanelIcon } from '../panel-icons.tsx'
import { resetAllSides, sideOf, sidesMoved, useSides, type Side } from '../panel-sides.ts'
import { NAV_STYLE_CHOICES, setNavStyle, useNavStyle, type NavStyle } from '../sidebar-nav.tsx'
import { formatBinding, useBindings } from '../shortcuts.ts'
import { showPaths, usePathsShown } from '../paths.ts'
import { showTokenCounts, useTokenCountsShown } from '../token-counts.ts'
import { showReportsByDefault, showStepsByDefault, useReportsDefault, useStepsDefault } from '../steps.ts'
import { Appearance } from '../themes.tsx'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS, settingAnchor } from './search.ts'
import { onPairedDevice } from '../paired-device.ts'

/** What the steps switch does: one plain sentence (the old line ended in a leftover fragment). */
export const STEPS_HINT = `Each turn’s steps show open instead of folded into one line that sums them up, in every ${CHAT_NOUN.one}.`

function Display() {
  const steps = useStepsDefault()
  const reports = useReportsDefault()
  return (
    <Section id={ANCHORS.display} title="Display">
      <SettingRow
        id={settingAnchor('steps')}
        name="Thinking and tool calls unfolded"
        hint={STEPS_HINT}
        more="Thinking shows only while a turn runs. Kothar doesn’t save it, so it’s gone once the turn ends."
      >
        <Switch label="Show thinking and tool calls unfolded" checked={steps} onChange={showStepsByDefault} />
      </SettingRow>
      <SettingRow
        id={settingAnchor('reports')}
        name="Subagent reports unfolded"
        hint={`Folded, a report shows one line until opened. Each report card keeps your own open or close.`}
      >
        <Switch label="Show subagent reports unfolded" checked={reports} onChange={showReportsByDefault} />
      </SettingRow>
      <FontRows />
      <ChatWidthRow />
    </Section>
  )
}

// The interface font, text size and weight (fonts.ts), for every chat and panel. Code keeps its monospace font.
function FontRows() {
  const { font, size, weight } = useFonts()
  const away = onPairedDevice()
  const installed = useInstalledFonts()
  // Which one has its Custom… box open.
  const [typing, setTyping] = useState<'font' | 'size' | null>(null)
  // Listed only once a menu that needs them opens (no effect): the core's first listing takes seconds on macOS.
  const listFonts = () => void loadInstalledFonts(fetchInstalledFonts)
  const pickFont = (next: string) => setFonts({ font: next, weight: nearestWeight(weight, weightsFor(next, installed)) })
  const weights = weightsFor(font, installed)
  const family = familyOf(font)
  const listed = family !== undefined && installed?.some((f) => f.family.toLowerCase() === family.toLowerCase())
  const fontOptions: SelectOption[] = [
    ...FONT_CHOICES.map((c) => ({ value: c.value, label: c.label, style: { fontFamily: c.stack } })),
    ...(family !== undefined && !listed
      ? [{ value: font, label: installed ? `${family} (not installed)` : family, style: installed ? undefined : { fontFamily: fontStack(font) } }]
      : []),
    { value: CUSTOM, label: 'Custom…' },
    // The list is of the computer's fonts, which a paired device doesn't have.
    ...(away ? [] : installed
      ? installed.map((f) => ({ value: familyValue(f.family), label: f.family, group: INSTALLED, style: { fontFamily: fontStack(familyValue(f.family)) } }))
      : [{ value: 'listing', label: 'Listing…', group: INSTALLED, disabled: true }]),
  ]
  const sizes: number[] = SIZE_CHOICES.includes(size as (typeof SIZE_CHOICES)[number]) ? [...SIZE_CHOICES] : [...SIZE_CHOICES, size].sort((a, b) => a - b)
  return (
    <>
      <SettingRow
        id={settingAnchor('font')}
        name="Font"
        hint={away ? 'For the whole app' : 'For the whole app: a bundled font, or any font on this computer'}
        more="Code keeps its monospace font."
      >
        {typing === 'font' && (
          <CustomBox
            label="Font name"
            placeholder="Font name"
            initial={family ?? ''}
            check={(text) => (text.trim() ? undefined : 'Type a font name')}
            done={(text) => {
              setTyping(null)
              if (text !== undefined) pickFont(familyValue(text.trim()))
            }}
          />
        )}
        <Select
          label="Font"
          value={font}
          options={fontOptions}
          search={{ label: 'Search fonts', empty: 'No fonts match' }}
          onOpen={away ? undefined : listFonts}
          onChange={(value) => (value === CUSTOM ? setTyping('font') : pickFont(value))}
        />
      </SettingRow>
      <SettingRow id={settingAnchor('font-size')} name="Font size" hint="The interface's text size; chat text is a step larger">
        {typing === 'size' && (
          <CustomBox
            label="Font size in px"
            placeholder="px"
            initial={String(size)}
            numeric
            check={(text) => {
              const px = Number(text)
              return Number.isInteger(px) && px >= SIZE_RANGE.min && px <= SIZE_RANGE.max ? undefined : `${SIZE_RANGE.min} to ${SIZE_RANGE.max} px`
            }}
            done={(text) => {
              setTyping(null)
              if (text !== undefined) setFonts({ size: Number(text) })
            }}
          />
        )}
        <Select
          label="Font size"
          value={String(size)}
          options={[
            ...sizes.map((px) => ({ value: String(px), label: px === defaultFontSize() ? `${px} px (default)` : `${px} px` })),
            { value: CUSTOM, label: 'Custom…' },
          ]}
          onChange={(value) => (value === CUSTOM ? setTyping('size') : setFonts({ size: Number(value) }))}
        />
      </SettingRow>
      <SettingRow
        id={settingAnchor('font-weight')}
        name="Font weight"
        hint="How heavy body text is, out of the weights the font has"
        more="Bold text and headings stay that much heavier."
      >
        <Select
          label="Font weight"
          onOpen={listFonts}
          value={String(nearestWeight(weight, weights))}
          options={WEIGHT_CHOICES.filter((c) => weights.includes(c.value)).map((c) => ({
            value: String(c.value),
            label: `${c.label} ${c.value}`,
            style: { fontWeight: c.value },
          }))}
          onChange={(value) => setFonts({ weight: Number(value) })}
        />
      </SettingRow>
    </>
  )
}

const CUSTOM = 'custom'
const INSTALLED = 'Installed fonts'

/**
 * A Custom… box beside its menu: Enter or leaving it saves what's typed if check passes (its message shows inline
 * otherwise); Esc closes it unchanged.
 */
function CustomBox({
  label,
  placeholder,
  initial,
  numeric,
  check,
  done,
}: {
  label: string
  placeholder: string
  initial: string
  numeric?: boolean
  check: (text: string) => string | undefined
  done: (text?: string) => void
}) {
  const [text, setText] = useState(initial)
  const problem = check(text)
  const finish = () => done(problem ? undefined : text)
  return (
    <span className="flex items-center gap-6">
      {problem && text !== initial && <span className="text-sm text-red">{problem}</span>}
      <input
        aria-label={label}
        placeholder={placeholder}
        className={numeric ? 'w-56' : 'w-140'}
        inputMode={numeric ? 'numeric' : undefined}
        spellCheck={false}
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish()
          else if (e.key === 'Escape') {
            e.stopPropagation()
            done()
          }
        }}
      />
    </span>
  )
}

// How wide the chat column is, for every chat (it never grows past the window). The open chat behind Settings follows
// the slider at once while it's dragged; letting go, a key or Reset saves it. Reset shows only off the default.
function ChatWidthRow() {
  const px = useColumnPx()
  const reset = () => setColumnPx(COLUMN_PX.default)
  return (
    <SettingRow id={settingAnchor('chat-width')} name="Chat width" hint="How wide the messages and the message box are, in every chat" wide>
      <button
        type="button"
        className={`rounded-sm px-4 text-sm text-muted transition-[opacity,visibility] hover:text-text @max-[600px]/settings:order-last ${px === COLUMN_PX.default ? 'invisible opacity-0' : 'opacity-100'}`}
        onClick={reset}
        data-column-reset
      >
        Reset
      </button>
      <Slider
        label="Chat width"
        value={px}
        min={COLUMN_PX.min}
        max={COLUMN_PX.max}
        steps={COLUMN_STOPS}
        mark={COLUMN_PX.default}
        unit="px"
        shiftStops={COLUMN_SHIFT_STEPS}
        onInput={previewColumnPx}
        onCommit={setColumnPx}
        onReset={reset}
      />
    </SettingRow>
  )
}

const NAV_ROWS: Record<Side, { name: string; hint: string; more: string }> = {
  left: {
    name: 'Left sidebar',
    hint: 'How the launchers under Home show: named rows, or a row of icons',
    more: 'Launchers are Artifacts, Research, Notes and the like. Named rows show their keys.',
  },
  right: {
    name: 'Right sidebar',
    hint: 'How the panel tabs show: named rows, or a row of icons',
    more: 'Panel tabs are Git, Plan, Memory and the like. With one tab, none show.',
  },
}

// How each sidebar shows its way around (sidebar-nav.tsx): a list of named rows, or a row of icons.
function SidebarNavigation() {
  const left = useNavStyle('left')
  const right = useNavStyle('right')
  return (
    <Section id={ANCHORS.sidebarNav} title="Sidebar navigation">
      {(['left', 'right'] as const).map((side) => (
        <SettingRow key={side} id={settingAnchor('sidebar-nav', side)} name={NAV_ROWS[side].name} hint={NAV_ROWS[side].hint} more={NAV_ROWS[side].more}>
          <Select
            label={`${NAV_ROWS[side].name} navigation`}
            value={side === 'left' ? left : right}
            options={NAV_STYLE_CHOICES}
            onChange={(value) => setNavStyle(side, value as NavStyle)}
          />
        </SettingRow>
      ))}
    </Section>
  )
}

function ShownPaths() {
  const paths = usePathsShown()
  return (
    <Section id={ANCHORS.paths} title="File paths">
      <SettingRow id={settingAnchor('paths', 'header')} name="At the top of a space">
        <Switch label="Show paths at the top of a space" checked={paths.header} onChange={(on) => showPaths('header', on)} />
      </SettingRow>
      <SettingRow id={settingAnchor('paths', 'context')} name="In a space’s folders panel">
        <Switch label="Show paths in a space’s folders panel" checked={paths.context} onChange={(on) => showPaths('context', on)} />
      </SettingRow>
    </Section>
  )
}

/** Whether ≈token counts show, in a space's folders panel and in Settings → Tools and context (token-counts.ts). */
function TokenCounts() {
  const shown = useTokenCountsShown()
  return (
    <Section id={ANCHORS.tokenCounts} title="Token counts">
      <SettingRow id={settingAnchor('tokens', 'shown')} name="Show token counts" description="How much each part of the context adds to every message, as an estimate">
        <Switch label="Show token counts" checked={shown} onChange={showTokenCounts} />
      </SettingRow>
    </Section>
  )
}

/** The Icons section's line: its switches hide icons, and Reset order puts moved ones back. There's no right-click. */
export const ICONS_HINT = 'Which icons the sidebars show. Reset order puts moved icons back where they started.'

// The Icons section's anchor, for links and settings search.
export const ICONS_ANCHOR = ANCHORS.icons

/**
 * Which icons the sidebars' rows show (icon-visibility.ts): each one, with its icon and where it comes from, and a
 * switch. Spaces and General can't be hidden: each is the only way into its view.
 */
function Icons({ extensions }: { extensions: ExtensionInfo[] }) {
  const choices = useIconChoices()
  const sides = useSides()
  const moved = sidesMoved(sides)
  const known = useKnownIcons((id) => extensions.some((e) => e.id === id && e.enabled))
  const nameOf = (id?: string) => (id ? (extensions.find((e) => e.id === id)?.name ?? id) : 'Kothar')
  const allShown = known.every((i) => iconShown(i.id, choices))
  const palette = formatBinding(useBindings().commandPalette ?? null)
  return (
    <Section
      id={ICONS_ANCHOR}
      title="Icons"
      hint={ICONS_HINT}
      more={`A hidden one still opens from the command palette${palette ? ` (${palette})` : ''} and its shortcut.`}
      action={
        <>
          <Button variant="ghost" disabled={!moved} onClick={resetAllSides}>
            Reset order
          </Button>
          <Button variant="ghost" disabled={allShown} onClick={showAllIcons}>
            Show all
          </Button>
        </>
      }
    >
      {known.map((icon) => {
        const always = ALWAYS_SHOWN.has(icon.id)
        const where = sideOf(icon.id, icon.home, sides) === 'left' ? 'left sidebar' : 'right sidebar'
        return (
          <SettingRow
            key={icon.id}
            id={settingAnchor('icon', icon.id)}
            name={
              <span className="flex items-center gap-8">
                <span aria-hidden="true" className="text-muted">
                  <PanelIcon icon={icon.icon} title={icon.label} />
                </span>
                {icon.label}
              </span>
            }
            description={
              always ? `${nameOf(icon.extension)} · ${where} · always shown` : `${nameOf(icon.extension)} · ${where}`
            }
          >
            <Switch
              label={`Show the ${icon.label} icon`}
              checked={iconShown(icon.id, choices)}
              disabled={always}
              onChange={(on) => showIcon(icon.id, on)}
            />
          </SettingRow>
        )
      })}
    </Section>
  )
}

export function AppearancePage({ openMarketplace, extensions = [] }: { openMarketplace?: () => void; extensions?: ExtensionInfo[] }) {
  return (
    <>
      <div id={ANCHORS.theme} className="flex scroll-mt-12 flex-col rounded-sm transition-[background-color,box-shadow]">
        <Appearance browse={openMarketplace} />
      </div>
      <Display />
      <SidebarNavigation />
      <Icons extensions={extensions} />
      <ShownPaths />
      <TokenCounts />
    </>
  )
}
