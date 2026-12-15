'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { NavLink, NavSection, NavSectionId } from '@/lib/nav'
import NavIcon from './NavIcon'
import { useViewAs } from './useViewAs'

const COLLAPSED_KEY = 'navCollapsed'

type Collapsed = Partial<Record<NavSectionId, boolean>>

function readCollapsed(): Collapsed {
  try {
    return JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}') as Collapsed
  } catch {
    return {}
  }
}

/** Which sections are folded away, remembered per browser. */
function useCollapsed() {
  const [collapsed, setCollapsed] = useState<Collapsed>(readCollapsed)
  const toggle = (section: NavSection, folded: boolean) => {
    const next = { ...collapsed, [section.id]: !folded }
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
    } catch {
      // Private windows may refuse storage; the section still folds for this visit.
    }
  }
  return { isCollapsed: (s: NavSection) => collapsed[s.id] ?? s.startsCollapsed, toggle }
}

/** A number for what is waiting; failing that, a dot for something new. */
export function NavBadge({ link }: { link: Pick<NavLink, 'count' | 'dot'> }) {
  if (link.count) {
    return (
      <span className="ml-auto bg-primary text-[#111827] text-xs font-bold min-w-5 px-1.5 py-0.5 rounded-full text-center">
        <span className="sr-only">, waiting for you: </span>
        {link.count}
      </span>
    )
  }
  if (link.dot) {
    return (
      <span
        role="img"
        aria-label="New updates"
        className="ml-auto size-2 rounded-full bg-primary"
      />
    )
  }
  return null
}

function Item({
  link,
  current,
  sub,
  large,
}: {
  link: NavLink
  current: string | null
  sub?: boolean
  large?: boolean
}) {
  const active = link.href === current
  const className = `flex items-center gap-3 rounded-lg no-underline transition-colors ${
    large ? 'px-3 py-3 text-base' : 'px-3 py-1.5 text-[0.95rem]'
  } ${sub ? 'pl-10 text-text-light text-sm' : 'text-brand-text'} ${
    active ? 'bg-accent text-primary-text font-bold' : 'hover:bg-brand-bg'
  }`
  const content = (
    <>
      {link.icon && <NavIcon name={link.icon} />}
      <span className="min-w-0 truncate">
        {link.label}
        {link.note && <span className="text-xs text-text-light font-normal"> · {link.note}</span>}
      </span>
      <NavBadge link={link} />
    </>
  )
  return (
    <li>
      {link.external ? (
        <a href={link.href} className={className}>
          {content}
        </a>
      ) : (
        <Link href={link.href} className={className} aria-current={active ? 'page' : undefined}>
          {content}
        </Link>
      )}
      {link.children && (
        <ul>
          {link.children.map((child) => (
            <Item key={child.href} link={child} current={current} sub large={large} />
          ))}
        </ul>
      )}
    </li>
  )
}

/** Switches a member of staff to the volunteer's view, to check what the boxed sections hide. */
function ViewAsVolunteer({ onDone, large }: { onDone?: () => void; large?: boolean }) {
  const viewAs = useViewAs()
  return (
    <button
      type="button"
      disabled={viewAs.switching}
      onClick={() => void viewAs.toggle().then(onDone)}
      className={`mt-1 flex w-full items-center gap-2 rounded-lg bg-transparent border-0 px-3 text-left ${large ? 'py-3 text-base' : 'py-1.5 text-sm'} text-primary-text underline underline-offset-2 cursor-pointer hover:bg-brand-bg disabled:opacity-60`}
    >
      <NavIcon name="eye" />
      See what volunteers see
    </button>
  )
}

/**
 * The navigation's sections, each after the first under a heading that folds it away. Sections
 * only staff see sit in a tinted box under a lock, and the first offers the volunteer's view.
 */
export default function NavSections({
  sections,
  current,
  large,
  canViewAs,
  onViewAs,
}: {
  sections: NavSection[]
  current: string | null
  /** Bigger targets, for a finger in the phone's More sheet. */
  large?: boolean
  /** Offers the volunteer's view at the foot of the first staff-only section. */
  canViewAs?: boolean
  /** After switching to the volunteer's view, so a sheet can close. */
  onViewAs?: () => void
}) {
  const { isCollapsed, toggle } = useCollapsed()
  const viewAsIn = canViewAs ? sections.find((s) => s.staffOnly)?.id : undefined
  return (
    <>
      {sections.map((section) => {
        const folded = section.title !== null && isCollapsed(section)
        const listId = `nav-${section.id}${large ? '-more' : ''}`
        const staff = section.staffOnly
        return (
          <div
            key={section.id}
            className={[
              section.title && 'mt-4',
              // Pulled out by its own padding, so its links line up with those above.
              staff && '-mx-[5px] rounded-lg border border-staff-border bg-staff p-1',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {section.title && (
              <button
                type="button"
                aria-expanded={!folded}
                aria-controls={listId}
                onClick={() => toggle(section, folded)}
                className={`flex w-full items-center justify-between gap-2 bg-transparent border-0 cursor-pointer px-3 py-1 font-heading text-left hover:text-brand-text ${
                  staff
                    ? 'text-sm font-semibold text-brand-text'
                    : 'text-xs uppercase tracking-wider text-text-light'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {staff && <NavIcon name="lock" className="size-3.5 text-primary-text" />}
                  {section.title}
                </span>
                <span aria-hidden="true" className={`text-[0.6rem] ${folded ? '-rotate-90' : ''}`}>
                  ▾
                </span>
              </button>
            )}
            {!folded && (
              <ul
                id={listId}
                aria-label={section.title ?? 'Your work'}
                className="flex flex-col gap-0.5"
              >
                {section.links.map((link) => (
                  <Item key={link.href} link={link} current={current} large={large} />
                ))}
              </ul>
            )}
            {!folded && section.id === viewAsIn && (
              <ViewAsVolunteer onDone={onViewAs} large={large} />
            )}
          </div>
        )
      })}
    </>
  )
}
