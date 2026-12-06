/**
 * The page kit's pieces as React components, the 'kothar' module a React page imports
 * (import { Button, Row, Switch, Icon } from 'kothar'). Each draws the kit's classes (kit-css.ts), so a React page and a
 * plain one look the same, and className and the usual props pass through to tune them.
 */
import { createElement as h, type ReactNode } from 'react'

type Props = Record<string, unknown> & { className?: string; children?: ReactNode }

const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')

/** Any of Kothar's icons by name (the extension API's Icons list), in the text's colour. label: for one that means something. */
export function Icon({ name, size, label, className, style, ...rest }: Props & { name: string; size?: number; label?: string; style?: object }) {
  return h('span', {
    ...rest,
    className: classes('k-icon', className),
    'data-icon': name,
    ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }),
    ...((size || style) && { style: { ...(size && { width: size, height: size }), ...style } }),
  })
}

const VARIANTS = { default: undefined, primary: 'k-primary', ghost: 'k-ghost', danger: 'k-danger' } as const
const SIZES = { normal: undefined, small: 'k-small', icon: 'k-icon-button' } as const

/**
 * A button as Kothar draws one. variant: default, primary, ghost or danger. size: normal (mono capitals), small, or
 * icon (a square for an icon alone: give it a label, read by screen readers). icon: an icon before the text.
 */
export function Button({
  variant = 'default',
  size = 'normal',
  icon,
  label,
  className,
  children,
  ...rest
}: Props & { variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES; icon?: string; label?: string }) {
  return h(
    'button',
    { type: 'button', ...rest, ...(label && { 'aria-label': label }), className: classes(VARIANTS[variant], SIZES[size], className) || undefined },
    icon && h(Icon, { name: icon }),
    children,
  )
}

/**
 * An on/off switch. onChange gets the new value. label names it for screen readers when no text beside it does.
 */
export function Switch({ checked, onChange, label, className, ...rest }: Props & { checked?: boolean; onChange?: (checked: boolean) => void; label?: string }) {
  return h('input', {
    ...rest,
    type: 'checkbox',
    role: 'switch',
    className: classes('k-switch', className),
    ...(checked !== undefined && { checked }),
    ...(label && { 'aria-label': label }),
    onChange: (e: { currentTarget: HTMLInputElement }) => onChange?.(e.currentTarget.checked),
  })
}

/** A group of rows or any content, as a Settings group. */
export const Card = ({ className, children, ...rest }: Props) => h('div', { ...rest, className: classes('k-card', className) }, children)

/** A row: an optional icon, its title with a muted subtitle under it, and children at its end (a switch, a button). */
export function Row({ title, subtitle, icon, className, children, ...rest }: Props & { title: ReactNode; subtitle?: ReactNode; icon?: string }) {
  return h(
    'div',
    { ...rest, className: classes('k-row', className) },
    icon && h(Icon, { name: icon }),
    h('div', { className: 'k-row-text' }, h('span', { className: 'k-row-title' }, title), subtitle !== undefined && h('span', { className: 'k-row-subtitle' }, subtitle)),
    children,
  )
}

/** A short word beside a name, in mono capitals. tone: accent, green, amber or red. */
export const Badge = ({ tone, className, children, ...rest }: Props & { tone?: 'accent' | 'green' | 'amber' | 'red' }) =>
  h('span', { ...rest, className: classes('k-badge', tone && `k-${tone}`, className) }, children)

/** An empty state: an optional icon, a title, and a line or two under it. */
export function Empty({ icon, title, className, children, ...rest }: Props & { icon?: string; title: ReactNode }) {
  return h(
    'div',
    { ...rest, className: classes('k-empty', className) },
    icon && h(Icon, { name: icon }),
    h('strong', null, title),
    children !== undefined && h('p', null, children),
  )
}

/** A section label: Kothar's mono kicker. */
export const Label = ({ className, children, ...rest }: Props) => h('span', { ...rest, className: classes('k-label', className) }, children)

/** The 'kothar' module. */
export const KIT_COMPONENTS = { Badge, Button, Card, Empty, Icon, Label, Row, Switch }
