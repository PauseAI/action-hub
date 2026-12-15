'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useAuth } from '@/lib/auth-context'
import { useRequiredActions } from '@/lib/required-actions-context'
import { allLinks, currentHref, type Nav } from '@/lib/nav'
import { viewOf } from '@/components/required-actions/registry'
import { useFocusTrap } from '@/lib/hooks/useFocusTrap'
import Avatar from '@/components/Avatar'
import BackButton from '@/components/BackButton'
import BugReportDialog from '@/components/BugReportDialog'
import Button from '@/components/Button'
import { ThemeToggle } from '@/components/ThemeToggle'
import AccountActions from './AccountActions'
import NavIcon from './NavIcon'
import NavSections, { NavBadge } from './NavSections'
import { useNav } from './useNav'

const noSubscription = () => () => {}

/** A session is stored, so the app's frame can be laid out before the account has loaded. */
const hasStoredSession = () => localStorage.getItem('authToken') !== null

/** Opens the first required action; the banner under the header lists the rest. */
function RequiredActionButton({ className }: { className: string }) {
  const { actions, show } = useRequiredActions()
  const first = actions[0]
  if (!first) return null
  return (
    <button type="button" className={className} onClick={() => show(first.id)}>
      <span aria-hidden="true">● </span>
      {viewOf(first).label}
    </button>
  )
}

/** Closes on Escape and on a click outside `ref`, while `open`. */
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onClick)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onClick)
    }
  }, [open, close, ref])
}

function AccountMenu({ nav }: { nav: Nav }) {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, close, ref)
  return (
    <div ref={ref} className="relative">
      {open && (
        <div
          role="menu"
          aria-label="Account"
          className="absolute bottom-full inset-x-0 mb-1 flex flex-col rounded-lg border border-brand-border bg-surface p-1.5 shadow-lg"
        >
          <AccountActions account={nav.account} layout="menu" onDone={close} />
        </div>
      )}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-3 rounded-lg bg-transparent border-0 p-1.5 text-left cursor-pointer hover:bg-brand-bg"
      >
        <Avatar id={user?.id} name={nav.account.name} size="md" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-brand-text">{nav.account.name}</span>
          <span className="block truncate text-xs text-text-light">{nav.account.roles}</span>
        </span>
        <span aria-hidden="true" className="text-text-light">
          ⋯
        </span>
      </button>
    </div>
  )
}

function Sidebar({
  nav,
  current,
  onReportBug,
}: {
  nav: Nav | null
  current: string | null
  onReportBug: () => void
}) {
  return (
    <aside className="hidden lg:flex fixed inset-y-0 left-0 z-[100] w-64 flex-col border-r border-brand-border bg-surface">
      <div className="flex items-center gap-2 px-5 pt-5 pb-3">
        <BackButton />
        <Link
          href="/dashboard"
          className="font-display text-2xl font-black text-primary no-underline"
        >
          Action Hub
        </Link>
      </div>
      <RequiredActionButton className="mx-3 mb-2 rounded-lg border-0 bg-primary px-3 py-2 text-left text-sm font-bold text-[#111827] cursor-pointer hover:bg-primary-dark" />
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 pt-2 pb-4">
        {nav && (
          <NavSections
            sections={nav.sections}
            current={current}
            canViewAs={nav.account.canViewAs}
          />
        )}
      </nav>
      {nav && (
        <div className="border-t border-brand-border p-3">
          <button
            type="button"
            onClick={onReportBug}
            className="mb-1 flex w-full items-center gap-3 rounded-lg bg-transparent border-0 px-2 py-1.5 text-left text-[0.95rem] text-brand-text cursor-pointer hover:bg-brand-bg"
          >
            <NavIcon name="flag" />
            Report a bug or idea
          </button>
          <AccountMenu nav={nav} />
        </div>
      )}
    </aside>
  )
}

/** The phone's top bar: Back, the app's tile, where you are, and anything to settle. */
function PhoneBar({ title }: { title: string | null }) {
  return (
    <header className="lg:hidden sticky top-0 z-[100] border-b border-brand-border bg-surface">
      <div className="container flex items-center gap-3 py-3">
        <BackButton />
        <Link
          href="/dashboard"
          aria-label="Action Hub"
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary font-display text-base font-black text-[#111827] no-underline"
        >
          AH
        </Link>
        {title && <span className="font-heading text-xl truncate">{title}</span>}
        <RequiredActionButton className="ml-auto shrink-0 max-w-[55%] truncate rounded-full border-0 bg-primary px-3 py-1.5 text-sm font-bold text-[#111827] cursor-pointer" />
      </div>
    </header>
  )
}

function TabBar({
  nav,
  current,
  onMore,
}: {
  nav: Nav
  current: string | null
  onMore: () => void
}) {
  const tab = 'relative flex flex-1 flex-col items-center gap-0.5 pt-2 pb-1.5 text-xs no-underline'
  return (
    <nav
      aria-label="Tabs"
      className="lg:hidden fixed inset-x-0 bottom-0 z-[100] flex border-t border-brand-border bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      {nav.tabs.map((link) => {
        const active = link.href === current
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={active ? 'page' : undefined}
            className={`${tab} ${active ? 'text-primary-text font-bold' : 'text-text-light'}`}
          >
            {link.icon && <NavIcon name={link.icon} className="size-5" />}
            <span className="flex items-center gap-1">
              {link.label === 'My tasks' ? 'Tasks' : link.label}
              {(link.count || link.dot) && (
                <span className="absolute top-1 left-1/2 ml-2">
                  <NavBadge link={link} />
                </span>
              )}
            </span>
          </Link>
        )
      })}
      <button
        type="button"
        onClick={onMore}
        className={`${tab} bg-transparent border-0 cursor-pointer text-text-light`}
      >
        <NavIcon name="more" className="size-5" />
        More
        {nav.moreWaiting && (
          <span
            role="img"
            aria-label="Something is waiting"
            className="absolute top-1.5 left-1/2 ml-3 size-2 rounded-full bg-primary"
          />
        )}
      </button>
    </nav>
  )
}

/** Everything that isn't a tab, and the account's actions, in a sheet from the bottom. */
function MoreSheet({
  nav,
  current,
  onClose,
  onReportBug,
}: {
  nav: Nav
  current: string | null
  onClose: () => void
  onReportBug: () => void
}) {
  const { user } = useAuth()
  const trap = useFocusTrap(true)
  useEffect(() => {
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    // Grown to the sidebar's width (a tablet turned), the sheet has nothing left to do.
    const wide = window.matchMedia('(min-width: 1024px)')
    const onWide = () => {
      if (wide.matches) onClose()
    }
    document.addEventListener('keydown', onKey)
    wide.addEventListener('change', onWide)
    return () => {
      document.body.style.overflow = ''
      document.removeEventListener('keydown', onKey)
      wide.removeEventListener('change', onWide)
    }
  }, [onClose])
  return (
    <div
      className="lg:hidden fixed inset-0 z-[1500] flex flex-col justify-end bg-black/40"
      onClick={onClose}
    >
      <div
        ref={trap}
        role="dialog"
        aria-modal="true"
        aria-label="More"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90dvh] flex-col rounded-t-2xl bg-surface pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex items-center gap-3 border-b border-brand-border px-5 py-4">
          <Avatar id={user?.id} name={nav.account.name} size="md" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{nav.account.name}</span>
            <span className="block truncate text-sm text-text-light">{nav.account.roles}</span>
          </span>
          <Button variant="ghost" icon aria-label="Close" onClick={onClose}>
            ×
          </Button>
        </div>
        <nav aria-label="More" className="flex-1 overflow-y-auto px-3 py-3">
          <NavSections
            sections={nav.more}
            current={current}
            large
            canViewAs={nav.account.canViewAs}
            onViewAs={onClose}
          />
        </nav>
        <div className="border-t border-brand-border px-4 py-4">
          <AccountActions
            account={nav.account}
            layout="sheet"
            onReportBug={onReportBug}
            onDone={onClose}
          />
        </div>
      </div>
    </div>
  )
}

/** Signed out: the wordmark, the theme, and the way in. */
function PublicHeader() {
  const { loading } = useAuth()
  return (
    <header className="sticky top-0 z-[100] border-b border-brand-border bg-surface py-4">
      <div className="container flex items-center justify-between gap-2">
        <Link
          href="/"
          aria-label="Action Hub"
          className="font-display text-2xl font-black text-primary no-underline flex items-center"
        >
          <span
            aria-hidden="true"
            className="sm:hidden flex size-9 items-center justify-center rounded-lg bg-primary text-base text-[#111827]"
          >
            AH
          </span>
          <span aria-hidden="true" className="hidden sm:inline">
            Action Hub
          </span>
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle size="md" />
          {!loading && (
            <>
              <Button href="/login" variant="ghost" size="sm">
                Login
              </Button>
              <Button href="/signup" size="sm">
                Sign up
              </Button>
            </>
          )}
        </div>
      </div>
    </header>
  )
}

/**
 * The frame around every page. Signed in: a sidebar from 1024px up, and below that a top bar,
 * a tab bar and a More sheet, all built from navFor (lib/nav.ts). Signed out: a plain header.
 */
export default function AppShell({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const nav = useNav()
  const pathname = usePathname()
  const storedSession = useSyncExternalStore(noSubscription, hasStoredSession, () => false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [bugOpen, setBugOpen] = useState(false)

  // Following a link in the sheet leaves it behind.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMoreOpen(false)
  }, [pathname])

  const signedIn = nav !== null || (loading && storedSession)
  const current = nav && currentHref(nav, pathname)
  const title = nav && allLinks(nav).find((l) => l.href === current)?.label
  const openBug = useCallback(() => setBugOpen(true), [])
  const closeMore = useCallback(() => setMoreOpen(false), [])

  return (
    <>
      {signedIn ? (
        <>
          <Sidebar nav={nav} current={current} onReportBug={openBug} />
          <PhoneBar title={title ?? null} />
        </>
      ) : (
        <PublicHeader />
      )}
      <div
        className={`flex flex-1 flex-col ${signedIn ? 'lg:pl-64 max-lg:pb-[calc(4rem+env(safe-area-inset-bottom))]' : ''}`}
      >
        {children}
      </div>
      {nav && <TabBar nav={nav} current={current} onMore={() => setMoreOpen(true)} />}
      {nav && moreOpen && (
        <MoreSheet nav={nav} current={current} onClose={closeMore} onReportBug={openBug} />
      )}
      {user && <BugReportDialog isOpen={bugOpen} onClose={() => setBugOpen(false)} />}
    </>
  )
}
