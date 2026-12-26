// The one page of a Marketplace item, whatever its type: its name, who made it and its links, how it stands, then its
// buttons, with Install first. A type differs only in what it gives each part and in what comes under them. An MCP
// server's or a skill's page is drawn by its extension, so partsOf finds in that drawing what belongs at the top.
import type { ComponentProps, ReactNode } from 'react'
import type { ExtensionView } from '@kothar/extension-api'
import { Hint } from './controls.tsx'

type PageProps = Omit<ComponentProps<'article'>, 'title'> & {
  name: string
  author?: string
  links?: ReactNode
  /** Installed, its version, or why it can't be used. */
  state?: ReactNode
  actions?: ReactNode
}

export function ItemPage({ name, author, links, state, actions, children, ...rest }: PageProps) {
  return (
    <article {...rest} className="flex max-w-[64ch] flex-col gap-14" aria-label={name}>
      <div className="flex flex-col gap-4">
        {/* The tab already says what kind it is, so the title is just its name. */}
        <h3 className="text-page font-bold [font-stretch:104%]">{name}</h3>
        <span className="flex flex-wrap items-baseline gap-x-10 text-sm text-muted empty:hidden">
          {author && <span>by {author}</span>}
          {links}
        </span>
        <span className="flex flex-wrap items-baseline gap-x-8 text-sm empty:hidden" data-market-state>
          {state}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-6 empty:hidden" data-market-actions>
        {actions}
      </div>
      {children}
    </article>
  )
}

/** A link at the top of a page, opened in a new tab; its address is its hint, never its text. */
export function PageLink({ href, children, ...rest }: { href: string; children: ReactNode }) {
  return (
    <Hint text={href.replace(/^https:\/\//, '')}>
      <a
        {...rest}
        className="-my-3 inline-flex min-h-24 items-center whitespace-nowrap text-faint underline-offset-2 transition-colors duration-(--fast) hover:text-text hover:underline"
        href={href}
        target="_blank"
        rel="noreferrer"
      >
        {children}
      </a>
    </Hint>
  )
}

type Node<T extends ExtensionView['type']> = Extract<ExtensionView, { type: T }>

/**
 * What an extension drew for its item, split for the page: its web links and its install button (the one sending the
 * item's install action, on its own or alone in a row) for the top, and the rest, in order, for under it. An install
 * button inside a form stays there, as it needs what's filled in.
 */
export function partsOf(view: ExtensionView | undefined, install: string | undefined): { links: Node<'link'>[]; button?: Node<'button'>; view?: ExtensionView } {
  if (view?.type !== 'stack') return { links: [], view }
  const links: Node<'link'>[] = []
  let button: Node<'button'> | undefined
  const children = view.children.filter((child) => {
    if (child.type === 'link' && child.url.startsWith('https://')) return !links.push(child)
    const only = child.type === 'row' && child.children.length === 1 ? child.children[0]! : child
    if (button || install === undefined || only.type !== 'button' || only.action.name !== install || only.pick || only.confirm) return true
    button = only
    return false
  })
  return { links, button, view: { ...view, children } }
}
