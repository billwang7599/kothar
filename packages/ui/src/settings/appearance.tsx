// Settings → Appearance: the theme and how things show; where file paths show is under Advanced.
// These live in this window, not the garage.
import type { ExtensionInfo } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Switch } from '../controls.tsx'
import { ALWAYS_SHOWN, iconShown, showAllIcons, showIcon, useIconChoices, useKnownIcons } from '../icon-visibility.ts'
import { INBOX_ID } from '../inbox.ts'
import { PanelIcon } from '../panel-icons.tsx'
import { sideOf, useSides } from '../panel-sides.ts'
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
        hint={`Instead of folding them into "N steps". Each ${CHAT_NOUN.one} can override this in its General tab.`}
        description="Thinking shows only while a turn runs. Kothar doesn't save it, so it's gone once the turn ends."
      >
        <Switch label="Show thinking and tool calls unfolded" checked={steps} onChange={showStepsByDefault} />
      </SettingRow>
      <SettingRow
        id={settingAnchor('reports')}
        name="Worker reports unfolded"
        hint={`Folded, a report shows one line until opened. Each ${CHAT_NOUN.one} can override this in its General tab.`}
      >
        <Switch label="Show worker reports unfolded" checked={reports} onChange={showReportsByDefault} />
      </SettingRow>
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

// The Icons section's anchor, for links and (once it lists it) settings search.
export const ICONS_ANCHOR = 'section-icons'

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
              always
                ? `${nameOf(icon.extension)} · ${where} · always shown`
                : icon.id === INBOX_ID
                  ? `${nameOf(icon.extension)} · ${where} · shows while cards wait, even when hidden`
                  : `${nameOf(icon.extension)} · ${where}`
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
      <Icons extensions={extensions} />
      <Advanced page="appearance">
        <ShownPaths />
      </Advanced>
    </>
  )
}
