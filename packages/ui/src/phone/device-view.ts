// An extension's view as a paired device shows it (paired-device.ts): without the controls that only work at the
// computer. Those are a button or entry that opens the computer's file picker (pick) or shows something on its screen
// (actsOnComputer), a path's Show in Finder (reveal), a diff's "open this line in your editor", a form that takes only
// paths, and a link to the computer's own localhost, which stays as text. What that leaves empty goes too.
import type { ExtensionMenuItem, ExtensionView } from '@kothar/extension-api'
import { actsOnComputer } from '../paired-device.ts'

type Button = Extract<ExtensionView, { type: 'button' }>

const LOOPBACK = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?=[:/]|$)/i
const isPath = (placeholder = '') => /^[~/]/.test(placeholder) && !placeholder.includes('://')

const buttonWorks = (button: Pick<Button, 'label' | 'pick'>) => !button.pick && !actsOnComputer(button.label)
const views = (children: ExtensionView[]) => children.flatMap((child) => prune(child) ?? [])

function menuItems(items: ExtensionMenuItem[]) {
  const kept = items.filter((item) => 'type' in item || buttonWorks(item))
  return kept.some((item) => !('type' in item)) ? kept : []
}

function prune(view: ExtensionView): ExtensionView | undefined {
  switch (view.type) {
    case 'button':
      return buttonWorks(view) ? view : undefined
    case 'text':
      return view.reveal ? { ...view, reveal: false } : view
    case 'link':
      return LOOPBACK.test(view.url) ? { type: 'text', text: view.text, tone: 'muted' } : view
    case 'diff':
      return view.open ? { ...view, open: undefined } : view
    case 'form':
      return view.fields.length && view.fields.every((field) => isPath(field.placeholder)) ? undefined : view
    case 'menu':
    case 'actions': {
      const items = menuItems(view.items)
      return items.length ? { ...view, items } : undefined
    }
    case 'list':
      return {
        ...view,
        items: view.items.map((item) => ({
          ...item,
          ...(item.button && !buttonWorks(item.button) && { button: undefined }),
          ...(item.link && LOOPBACK.test(item.link.url) && { link: undefined, detail: item.detail ?? item.link.text }),
        })),
      }
    case 'row':
    case 'card': {
      const children = views(view.children)
      return children.length || !view.children.length ? { ...view, children } : undefined
    }
    case 'stack': {
      const children = views(view.children)
      const header = view.header && (views(view.header) as typeof view.header)
      return children.length || header?.length || !view.children.length ? { ...view, children, ...(header && { header }) } : undefined
    }
    case 'section': {
      const children = views(view.children)
      if (!children.length && view.children.length && !view.action) return undefined
      return { ...view, children, ...(view.buttons && { buttons: views(view.buttons) }) }
    }
    case 'notice':
    case 'message':
      return view.buttons ? { ...view, buttons: views(view.buttons) } : view
    case 'slider':
      return view.under ? { ...view, under: views(view.under) } : view
    case 'empty':
      return view.action && !buttonWorks(view.action) ? { ...view, action: undefined } : view
    case 'split':
      return { ...view, side: prune(view.side) ?? NOTHING, main: prune(view.main) ?? NOTHING }
    default:
      return view
  }
}

const NOTHING: ExtensionView = { type: 'stack', children: [] }
// One answer per view, so a redraw with the same view hands its parts the same objects.
const pruned = new WeakMap<ExtensionView, ExtensionView>()

/** The view without what only works at the computer. */
export function deviceView(view: ExtensionView): ExtensionView {
  const known = pruned.get(view)
  if (known) return known
  const shown = prune(view) ?? NOTHING
  pruned.set(view, shown)
  return shown
}
