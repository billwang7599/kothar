// Settings → Appearance: the theme and how things show; where file paths show is under Advanced.
// These live in this window, not the garage.
import type { ExtensionInfo } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Select, Switch } from '../controls.tsx'
import { FONT_CHOICES, setFonts, SIZE_CHOICES, useFonts, type FontChoice } from '../fonts.ts'
import { COLUMN_CHOICES, setColumnPx, useColumnPx } from '../layout.ts'
import { ALWAYS_SHOWN, iconShown, showAllIcons, showIcon, useIconChoices, useKnownIcons } from '../icon-visibility.ts'
import { PanelIcon } from '../panel-icons.tsx'
import { sideOf, useSides, type Side } from '../panel-sides.ts'
import { NAV_STYLE_CHOICES, setNavStyle, useNavStyle, type NavStyle } from '../sidebar-nav.tsx'
import { formatBinding, useBindings } from '../shortcuts.ts'
import { showPaths, usePathsShown } from '../paths.ts'
import { showReportsByDefault, showStepsByDefault, useReportsDefault, useStepsDefault } from '../steps.ts'
import { Appearance } from '../themes.tsx'
import { Advanced, Section, SettingRow } from './rows.tsx'
import { ANCHORS, settingAnchor } from './search.ts'

function Display() {
  const steps = useStepsDefault()
  const reports = useReportsDefault()
  return (
    <Section id={ANCHORS.display} title="Display">
      <SettingRow
        id={settingAnchor('steps')}
        name="Thinking and tool calls unfolded"
        hint={`Instead of folding them into "N steps", in every ${CHAT_NOUN.one}.`}
        description="Thinking shows only while a turn runs. Kothar doesn't save it, so it's gone once the turn ends."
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

// The interface font and text size (fonts.ts), for every chat and panel. Code keeps its monospace font.
function FontRows() {
  const { font, size } = useFonts()
  return (
    <>
      <SettingRow id={settingAnchor('font')} name="Font" hint="For the whole app. Default is Archivo; code keeps its monospace font">
        <Select
          label="Font"
          value={font}
          options={FONT_CHOICES.map((c) => ({ value: c.value, label: c.label }))}
          onChange={(value) => setFonts({ font: value as FontChoice })}
        />
      </SettingRow>
      <SettingRow id={settingAnchor('font-size')} name="Font size">
        <Select
          label="Font size"
          value={String(size)}
          options={SIZE_CHOICES.map((c) => ({ value: String(c.value), label: c.label }))}
          onChange={(value) => setFonts({ size: Number(value) })}
        />
      </SettingRow>
    </>
  )
}

// How wide the chat column is, for every chat (it never grows past the window).
function ChatWidthRow() {
  const px = useColumnPx()
  const known = COLUMN_CHOICES.some((c) => c.px === px)
  const choices = known ? COLUMN_CHOICES : [...COLUMN_CHOICES, { px, label: `${px} px` }]
  return (
    <SettingRow id={settingAnchor('chat-width')} name="Chat width" hint="How wide the messages and the message box are, in every chat">
      <Select
        label="Chat width"
        value={String(px)}
        options={choices.map((c) => ({ value: String(c.px), label: c.label }))}
        onChange={(value) => setColumnPx(Number(value))}
      />
    </SettingRow>
  )
}

const NAV_ROWS: Record<Side, { name: string; hint: string }> = {
  left: { name: 'Left sidebar', hint: 'How Artifacts, Research, Notes and other launchers show under Home: named rows with their keys, or a row of icons' },
  right: { name: 'Right sidebar', hint: 'How the panel tabs (Context, Git, Plan, …) show: named rows, or a row of icons. With one tab, none show' },
}

// How each sidebar shows its way around (sidebar-nav.tsx): a list of named rows, or a row of icons.
function SidebarNavigation() {
  const left = useNavStyle('left')
  const right = useNavStyle('right')
  return (
    <Section id={ANCHORS.sidebarNav} title="Sidebar navigation">
      {(['left', 'right'] as const).map((side) => (
        <SettingRow key={side} id={settingAnchor('sidebar-nav', side)} name={NAV_ROWS[side].name} hint={NAV_ROWS[side].hint}>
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
      <SettingRow id={settingAnchor('paths', 'context')} name="In the Context panel">
        <Switch label="Show paths in the Context panel" checked={paths.context} onChange={(on) => showPaths('context', on)} />
      </SettingRow>
    </Section>
  )
}

// The Icons section's anchor, for links and settings search.
export const ICONS_ANCHOR = ANCHORS.icons

/**
 * Which icons the sidebars' rows show (icon-visibility.ts): each one, with its icon and where it comes from, and a
 * switch. Spaces and General can't be hidden: each is the only way into its view.
 */
function Icons({ extensions }: { extensions: ExtensionInfo[] }) {
  const choices = useIconChoices()
  const sides = useSides()
  const known = useKnownIcons((id) => extensions.some((e) => e.id === id && e.enabled))
  const nameOf = (id?: string) => (id ? (extensions.find((e) => e.id === id)?.name ?? id) : 'Kothar')
  const allShown = known.every((i) => iconShown(i.id, choices))
  const palette = formatBinding(useBindings().commandPalette ?? null)
  return (
    <Section
      id={ICONS_ANCHOR}
      title="Icons"
      hint={`Which icons the sidebars’ icon rows show. A hidden one still opens from the command palette${palette ? ` (${palette})` : ''} and its shortcut. Right-click an icon to hide it.`}
      action={
        <Button variant="ghost" disabled={allShown} onClick={showAllIcons}>
          Show all
        </Button>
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
      <Advanced page="appearance">
        <ShownPaths />
      </Advanced>
    </>
  )
}
