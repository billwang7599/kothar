// The Changes tab's branch cards: a repo's stacks (stacks.ts) as groups of branches, one card each, newest on top. A
// stack is one card however many branches it holds; lone branches get a card each, the fourth on fold into "Other
// branches"; branches never pushed and branches already in main get one quiet card each. Built from git alone, so
// it works offline; GitHub's pull requests only add to it (gh extras).
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import type { Branch, RepoStacks } from './stacks.ts'

// Lone branches shown as cards of their own; past this many, the older ones share the "Other branches" card.
export const SINGLES_SHOWN = 3

export type GroupKind = 'stack' | 'single' | 'others' | 'local' | 'merged'

// A card's branches, top first. key names the group for the pop-out: stack:<bottom branch>, branch:<name>, or the kind.
export type BranchGroup = { key: string; kind: GroupKind; branches: Branch[]; newest: number }

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : /(s|sh|ch|x)$/.test(one) ? 'es' : 's'}`

// Not pushed: only on this Mac, or with commits its copy on origin hasn't got.
export const unpushed = (b: Branch) => b.local && (!b.pushed || !!b.ahead)

// The repo's branches as the tab's groups. hidden: folders whose branch already has a card of its own (a subagent's
// copy), so a lone branch checked out there isn't listed twice.
export function groupsOf(stacks: RepoStacks, hidden: Set<string> = new Set()): BranchGroup[] {
  const shown = (b: Branch) => !b.worktree || !hidden.has(b.worktree)
  const cards: BranchGroup[] = [
    ...stacks.stacks.map((s) => ({ key: `stack:${s.key}`, kind: 'stack' as const, branches: s.branches, newest: s.newest })),
    ...stacks.singles.filter(shown).map((b) => ({ key: `branch:${b.name}`, kind: 'single' as const, branches: [b], newest: b.date })),
  ].sort((a, b) => b.newest - a.newest || a.key.localeCompare(b.key))
  // Lone branches past the first few fold into one card; stacks never do.
  const singles = cards.filter((c) => c.kind === 'single')
  const folded = singles.length > SINGLES_SHOWN ? new Set(singles.slice(SINGLES_SHOWN)) : new Set<BranchGroup>()
  const groups = cards.filter((c) => !folded.has(c))
  const quiet = (key: 'others' | 'local' | 'merged', branches: Branch[]) => {
    if (branches.length) groups.push({ key, kind: key, branches, newest: Math.max(...branches.map((b) => b.date)) })
  }
  quiet('others', [...folded].map((c) => c.branches[0]!))
  quiet('local', stacks.localOnly.filter(shown))
  // Only branches on this Mac: a merged branch left on origin is GitHub's to tidy, and nothing here would delete it.
  quiet('merged', stacks.merged.filter((b) => b.local && !b.worktree))
  return groups
}

// What a card is called. A stack and a lone branch by their newest work, in the words its commit (or, with gh, its pull
// request) gave it; the branch's name is for the hint and the pop-out. title: a pull request's title for a branch.
export function groupTitle(group: BranchGroup, title: (b: Branch) => string = (b) => b.subject || b.name): string {
  if (group.kind === 'others') return 'Other branches'
  if (group.kind === 'local') return 'Only on this Mac'
  if (group.kind === 'merged') return 'Already in main'
  return title(group.branches[0]!)
}

// A card's one status line, in plain words: how many branches (or commits), and what stands out.
export function groupStatus(group: BranchGroup, baseName = 'main'): string {
  const { branches } = group
  const notPushed = branches.filter(unpushed).length
  if (group.kind === 'local') return `${plural(branches.length, 'branch')} never pushed`
  if (group.kind === 'merged') return `${plural(branches.length, 'branch')}, safe to delete`
  if (group.kind === 'others') return plural(branches.length, 'branch')
  if (group.kind === 'single') {
    const b = branches[0]!
    return [`${plural(b.adds, 'commit')} on ${baseName}`, ...(notPushed ? ['not pushed'] : [])].join(' · ')
  }
  return [plural(branches.length, 'branch'), ...(notPushed ? [`${notPushed} not pushed`] : [])].join(' · ')
}

// The card's hint: what the title leaves out. Its branches by name, top first, a few at most.
const HINT_BRANCHES = 6
export function groupHint(group: BranchGroup, opens?: string): string {
  const names = group.branches.slice(0, HINT_BRANCHES).map((b) => b.name)
  const more = group.branches.length - names.length
  const what =
    group.kind === 'stack'
      ? 'Branches that build on each other, newest on top'
      : group.kind === 'local'
        ? 'Branches on this Mac that were never pushed'
        : group.kind === 'merged'
          ? 'Branches whose work is already in the main branch'
          : group.kind === 'others'
            ? 'Older branches of their own, newest on top'
            : undefined
  return [what, ...names, ...(more > 0 ? [`and ${plural(more, 'more branch')}`] : []), opens].filter(Boolean).join('\n')
}

export type CardOptions = {
  // The default branch's short name, for "2 commits on main".
  baseName?: string
  // A pull request's title for a branch, when gh found one.
  title?: (b: Branch) => string
  // Marks a card carries besides "you're here", such as failing checks.
  badges?: (group: BranchGroup) => NonNullable<Extract<ExtensionView, { type: 'section' }>['badges']>
  // Clicking the card: the action and the popup it opens. Without it the card is a plain block.
  open?: (group: BranchGroup) => { action: ExtensionAction; popup: string }
}

export const HERE_BADGE = { text: 'you’re here', tone: 'accent' as const, hint: 'This space’s folder has one of these branches checked out' }

// One group's card: its title, a mark when the space's folder is on one of its branches, and one status line.
export function groupCard(group: BranchGroup, options: CardOptions = {}): Extract<ExtensionView, { type: 'section' }> {
  const here = group.branches.some((b) => b.here)
  const badges = [...(here ? [HERE_BADGE] : []), ...(options.badges?.(group) ?? [])]
  const open = options.open?.(group)
  const opens = open ? (group.kind === 'stack' ? 'Click to open the stack' : 'Click to open') : undefined
  return {
    type: 'section',
    title: groupTitle(group, options.title),
    hint: groupHint(group, opens),
    ...(badges.length && { badges }),
    ...(open ?? { key: group.key }),
    children: [{ type: 'text', text: groupStatus(group, options.baseName), tone: 'muted', small: true }],
  }
}

// The tab's Branches part for one repo: a heading, then its cards. Nothing at all when there's only main (or only the
// branch the card above already shows): the checkout's card says what there is, and an empty heading is clutter.
// repo: the repo's name, given when the space has more than one.
export function branchesView(stacks: RepoStacks, options: CardOptions & { repo?: string; hidden?: Set<string> } = {}): ExtensionView[] {
  const groups = groupsOf(stacks, options.hidden)
  if (!groups.length) return []
  const heading: ExtensionView = { type: 'heading', text: options.repo ? `Branches in ${options.repo}` : 'Branches' }
  const cardOptions = { ...options, ...(stacks.baseName && { baseName: stacks.baseName }) }
  return [heading, ...groups.map((g) => groupCard(g, cardOptions))]
}
