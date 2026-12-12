'use client'

import Link from 'next/link'
import { useAuth } from '@/lib/auth-context'
import type { Nav } from '@/lib/nav'
import { useTheme } from '@/components/ThemeProvider'
import { useViewAs } from './useViewAs'
import NavIcon, { type IconName } from './NavIcon'

const MENU_ITEM =
  'flex w-full items-center gap-3 px-3 py-2 rounded-md text-left text-brand-text no-underline bg-transparent border-0 cursor-pointer hover:bg-brand-bg disabled:opacity-60'
const SHEET_ITEM =
  'flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border border-brand-border text-brand-text no-underline bg-transparent cursor-pointer hover:bg-brand-bg disabled:opacity-60'

/**
 * What a person does with their account: their profile and settings, the theme, the
 * volunteer's view for staff, and signing out. A list in the sidebar's menu; a grid of buttons in
 * the phone's More sheet, which also reports a bug (the sidebar shows that outside its menu).
 */
export default function AccountActions({
  account,
  layout,
  onReportBug,
  onDone,
}: {
  account: Nav['account']
  layout: 'menu' | 'sheet'
  /** Offers "Report a bug" among the actions. */
  onReportBug?: () => void
  /** After any action, so the menu or sheet can close. */
  onDone: () => void
}) {
  const { logout } = useAuth()
  const { resolvedTheme, setTheme } = useTheme()
  const viewAs = useViewAs()
  const dark = resolvedTheme === 'dark'
  const item = layout === 'menu' ? MENU_ITEM : SHEET_ITEM
  const role = layout === 'menu' ? { role: 'menuitem' } : {}

  const button = (label: string, icon: IconName, onClick: () => void, disabled = false) => (
    <button type="button" className={item} onClick={onClick} disabled={disabled} {...role}>
      <NavIcon name={icon} />
      {label}
    </button>
  )

  const actions = (
    <>
      {account.links.map((link) => (
        <Link key={link.href} href={link.href} className={item} onClick={onDone} {...role}>
          {link.icon && <NavIcon name={link.icon} />}
          {link.label}
        </Link>
      ))}
      {onReportBug &&
        button('Report a bug or give feedback', 'flag', () => {
          onDone()
          onReportBug()
        })}
      {button(dark ? 'Light mode' : 'Dark mode', dark ? 'sun' : 'moon', () =>
        setTheme(dark ? 'light' : 'dark'),
      )}
      {account.canViewAs &&
        button(viewAs.label, 'eye', () => void viewAs.toggle().then(onDone), viewAs.switching)}
    </>
  )
  const signOut = button('Sign out', 'signout', () => {
    onDone()
    void logout()
  })

  if (layout === 'menu') {
    return (
      <>
        {actions}
        <div role="separator" className="my-1 border-t border-brand-border" />
        {signOut}
      </>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">{actions}</div>
      {signOut}
    </div>
  )
}
