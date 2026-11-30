// Settings → Appearance: the theme and how things show; where file paths show is under Advanced.
// These live in this window, not the garage.
import { CHAT_NOUN, Switch } from '../controls.tsx'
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

export function AppearancePage({ openMarketplace }: { openMarketplace?: () => void }) {
  return (
    <>
      <div id={ANCHORS.theme} className="flex scroll-mt-12 flex-col rounded-sm transition-[background-color,box-shadow]">
        <Appearance browse={openMarketplace} />
      </div>
      <Display />
      <Advanced page="appearance">
        <ShownPaths />
      </Advanced>
    </>
  )
}
