'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/lib/auth-context'
import type { ChapterAccess } from '@/lib/chapter-access'
import { mayUseOpportunities } from '@/lib/opportunities-launch'
import { canManageOpportunities } from '@/lib/permissions'
import { ApprovalStatus } from '@/generated/prisma/enums'

/** Approved, or an admin: past the approval gate that keeps applicants to Home. */
export function isApprovedMember(user: { approvalStatus: string; isAdmin: boolean } | null) {
  return Boolean(user && (user.approvalStatus === ApprovalStatus.approved || user.isAdmin))
}

type Gated = {
  id: number
  approvalStatus: string
  isAdmin: boolean
  emailConfirmed: boolean
  access: ChapterAccess
}

/** Past useRequireConfirmed: approved, with the email proven (admins need not). */
export const isConfirmedMember = (user: Gated | null) =>
  Boolean(user && isApprovedMember(user) && (user.emailConfirmed || user.isAdmin))

/** Past useRequireStaff: a global admin, or a chapter's lead or deputy. */
export const isStaffUser = (user: Gated | null) =>
  Boolean(user && (user.access.globalAdmin || user.access.role))

/** Past useRequireOpportunities. */
export const isOpportunitiesUser = (user: Gated | null) =>
  Boolean(user && mayUseOpportunities(user))

/** Past useRequireOpportunityManager. */
export const isOpportunityManager = (user: Gated | null) =>
  Boolean(user && canManageOpportunities(user))

/** Past useRequireAdmin. */
export const isGlobalAdminUser = (user: Gated | null) => Boolean(user?.isAdmin)

export function useRequireAuth() {
  const router = useRouter()
  const auth = useAuth()
  useEffect(() => {
    if (!auth.loading && !auth.user) router.replace('/login')
  }, [auth.user, auth.loading, router])
  return auth
}

/** Where a volunteer lands when a page needs approval they don't have yet. */
export const PENDING_URL = '/dashboard'

/** Where someone lands from an admin page they may not open; see the projects page. */
export const NO_ACCESS_NOTICE_URL = '/projects?notice=no-access'

/** The same, from a page for whoever runs Opportunities. */
export const OPPORTUNITIES_NOTICE_URL = '/projects?notice=opportunities'

/** The same, from a page only global admins may open. */
export const GLOBAL_ADMIN_NOTICE_URL = '/projects?notice=global-admin-only'

/**
 * For pages only approved volunteers (and admins) may use. `user` stays null until the
 * volunteer is known to be approved, so the page shows its loading state rather than
 * flashing content before the redirect.
 */
export function useRequireApproved() {
  const router = useRouter()
  const auth = useAuth()
  const isApproved = isApprovedMember(auth.user)
  useEffect(() => {
    if (auth.loading) return
    if (!auth.user) router.replace('/login')
    else if (!isApproved) router.replace(PENDING_URL)
  }, [auth.user, auth.loading, isApproved, router])
  return { ...auth, user: isApproved ? auth.user : null }
}

/** Where an approved volunteer with an unconfirmed email is sent from a project page. */
export const VERIFY_EMAIL_URL = '/verify-email'

/**
 * For project pages: approved, and the email proven. An unconfirmed volunteer is sent to the
 * page that asks them to confirm, so a direct link to a project is no way round the gate.
 */
export function useRequireConfirmed() {
  const router = useRouter()
  const auth = useRequireApproved()
  const needsConfirmation = Boolean(auth.user && !isConfirmedMember(auth.user))
  useEffect(() => {
    if (needsConfirmation) router.replace(VERIFY_EMAIL_URL)
  }, [needsConfirmation, router])
  return { ...auth, user: needsConfirmation ? null : auth.user }
}

/** For pages only a global admin may use. */
export function useRequireAdmin() {
  const router = useRouter()
  const auth = useAuth()
  useEffect(() => {
    if (!auth.loading && !auth.user) router.replace('/login')
    if (!auth.loading && auth.user && !isGlobalAdminUser(auth.user)) {
      router.replace(GLOBAL_ADMIN_NOTICE_URL)
    }
  }, [auth.user, auth.loading, router])
  return auth
}

const noAccessNotice = () => NO_ACCESS_NOTICE_URL
const managerNotice = () => OPPORTUNITIES_NOTICE_URL
/** A lead or deputy is turned away only while chapters do not have Opportunities. */
const opportunitiesNotice = (user: Gated) =>
  isStaffUser(user) ? OPPORTUNITIES_NOTICE_URL : NO_ACCESS_NOTICE_URL

/** For a page open only to those `admits` accepts; anyone else is sent away. */
function useRequireRole(
  admits: (user: Gated | null) => boolean,
  noticeFor: (user: Gated) => string = noAccessNotice,
) {
  const router = useRouter()
  const auth = useAuth()
  const admitted = admits(auth.user)
  useEffect(() => {
    if (!auth.loading && !auth.user) router.replace('/login')
    if (!auth.loading && auth.user && !admitted) router.replace(noticeFor(auth.user))
  }, [auth.user, auth.loading, admitted, noticeFor, router])
  return { ...auth, user: admitted ? auth.user : null }
}

/** For pages a chapter's lead or deputies may use as well as a global admin. */
export const useRequireStaff = () => useRequireRole(isStaffUser)

/** For the Opportunities pages (lib/opportunities-launch.ts). */
export const useRequireOpportunities = () =>
  useRequireRole(isOpportunitiesUser, opportunitiesNotice)

/** For the pages that add and edit opportunities. */
export const useRequireOpportunityManager = () =>
  useRequireRole(isOpportunityManager, managerNotice)
