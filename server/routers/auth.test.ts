import { suppressAddresses, suppressionKey } from '@/lib/email-suppression'
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { MERGED_ACCOUNT_MESSAGE, mergeAccounts } from '@/lib/account-merge'
import { SUSPENDED_MESSAGE } from '@/lib/suspension'
import { createApiToken } from '@/lib/api-tokens'
import {
  createVolunteer,
  createAdmin,
  createSuperAdmin,
  createProject,
  createQuickTask,
  createSkill,
  TEST_PASSWORD,
  createStaffInvite,
  createChapter,
  createChapterDeputy,
  createLocalGroup,
  createMember,
  createOnboardingMember,
} from '@/test/factories'
import { clientAs, anon } from '@/test/rpc'
import { rateLimit } from '@/test/fakes/rate-limit'
import { hashToken } from '@/lib/auth'

const denyNext = () => rateLimit.denyNext()

import { emails, linkParam } from '@/test/fakes/email'
import { google } from '@/test/fakes/google'

const subjects = {
  confirm: 'Welcome to Action Hub: please confirm your email',
  welcome: 'Welcome to Action Hub!',
  reset: 'Reset your Action Hub password',
  received: 'Your Action Hub application has been received',
  approved: 'Your Action Hub application has been approved',
}
const sentSubjects = () => emails.sent.map((e) => e.subject)

beforeEach(() => vi.clearAllMocks())

const signupInput = (email: string, extra: Record<string, unknown> = {}) => ({
  name: 'New Person',
  email,
  password: 'a-long-password',
  bio: 'A biography that is comfortably over twenty characters',
  country: 'UK',
  availabilityHoursPerWeek: 4,
  applicationMessage: 'An application message that is long enough to pass',
  ...extra,
})

describe('auth.login', () => {
  it('issues a session for valid credentials and rejects everything else', async () => {
    const vol = await createVolunteer({ email: 'ann@example.com' })
    const res = await anon().auth.login({ email: '  ANN@example.com ', password: TEST_PASSWORD })
    expect(res).toMatchObject({ wasPromoted: false, message: 'Login successful' })
    expect(
      await prisma.session.findFirst({ where: { tokenHash: hashToken(res.token) } }),
    ).toMatchObject({ volunteerId: vol.id })

    await expect(anon().auth.login({ email: '', password: 'x' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    })
    await expect(
      anon().auth.login({ email: 'nobody@example.com', password: 'x' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(
      anon().auth.login({ email: 'ann@example.com', password: 'wrong' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    const noPw = await createVolunteer({ passwordHash: null })
    await expect(anon().auth.login({ email: noPw.email!, password: 'x' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message:
        'This account has no password. Sign in with Google, or reset your password to set one.',
    })
    await expect(
      anon().auth.login({ email: 'nobody@example.com', password: 'x' }),
    ).rejects.toMatchObject({ message: 'Invalid email or password' })
    await expect(
      anon().auth.login({ email: 'ann@example.com', password: 'wrong' }),
    ).rejects.toMatchObject({ message: 'Invalid email or password' })
    denyNext()
    await expect(
      anon().auth.login({ email: 'ann@example.com', password: TEST_PASSWORD }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
  })

  it('promotes on login via ADMIN_EMAILS bootstrap or a pending invite', async () => {
    const boot = await createVolunteer({ email: 'admin5@example.com', isAdmin: false })
    expect(
      (await anon().auth.login({ email: boot.email!, password: TEST_PASSWORD })).wasPromoted,
    ).toBe(true)
    const inviter = await createAdmin()
    const invited = await createVolunteer({ email: 'invited@example.com' })
    await createStaffInvite({
      email: 'invited@example.com',
      inviteToken: 't1',
      invitedById: inviter.id,
      expiresAt: new Date(Date.now() + 60_000),
    })
    const res = await anon().auth.login({ email: 'invited@example.com', password: TEST_PASSWORD })
    expect(res.message).toContain('granted admin access')
    expect(
      await prisma.chapterDeputy.findUnique({ where: { volunteerId: invited.id } }),
    ).not.toBeNull()
  })
  it('does not promote an account whose email is unconfirmed', async () => {
    // A pending applicant repoints their account at an invited address (or an
    // ADMIN_EMAILS address) without ever confirming it, then logs back in.
    const inviter = await createAdmin()
    await createStaffInvite({
      email: 'ceo@example.com',
      inviteToken: 't-unconfirmed',
      invitedById: inviter.id,
      expiresAt: new Date(Date.now() + 60_000),
    })
    for (const target of ['ceo@example.com', 'admin12@example.com']) {
      const applicant = await createVolunteer({ approvalStatus: 'pending', emailConfirmed: false })
      await clientAs(applicant).auth.changeEmail({ newEmail: target, password: TEST_PASSWORD })
      const res = await anon().auth.login({ email: target, password: TEST_PASSWORD })
      expect(res.wasPromoted).toBe(false)
      expect(
        await prisma.volunteer.findUniqueOrThrow({ where: { id: applicant.id } }),
      ).toMatchObject({ isAdmin: false, approvalStatus: 'pending', emailConfirmed: false })
    }
    expect(
      await prisma.adminInvite.findUniqueOrThrow({ where: { inviteToken: 't-unconfirmed' } }),
    ).toMatchObject({ status: 'pending', acceptedById: null })
  })
})

describe('auth.signup', () => {
  it('takes an application with no bio or skills, by either route', async () => {
    const { bio: _b, ...noBio } = signupInput('nobio@example.com')
    await anon().auth.signup(noBio)
    const { email: _e, password: _p, name: _n, ...form } = noBio
    google.accept('no-bio', { email: 'nobio.google@example.com', name: 'No Bio' })
    await anon().auth.completeGoogleSignup({ ...form, credential: 'no-bio' })
    for (const email of ['nobio@example.com', 'nobio.google@example.com']) {
      const row = await prisma.volunteer.findFirstOrThrow({
        where: { email },
        include: { skills: true },
      })
      expect(row).toMatchObject({ bio: null, approvalStatus: 'pending' })
      expect(row.skills).toEqual([])
    }
    await expect(
      anon().auth.signup({ ...signupInput('short@example.com'), bio: 'short' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('creates a pending applicant, sends a confirmation, and alerts admins', async () => {
    const admin = await createAdmin()
    const skill = await createSkill()
    const res = await anon().auth.signup(
      signupInput('New@Example.com', { skillIds: [skill.id, skill.id], discordHandle: 'd' }),
    )
    expect(res.pending).toBe(true)
    expect(res.emailVerificationToken).toBeTruthy()
    const row = await prisma.volunteer.findUniqueOrThrow({
      where: { id: res.id },
      include: { skills: true },
    })
    expect(row).toMatchObject({
      email: 'new@example.com',
      approvalStatus: 'pending',
      emailConfirmed: false,
      discordHandle: 'd',
      consentMakeProfileVisibleInDirectory: true,
    })
    expect(row.skills).toHaveLength(1)
    const confirm = emails.lastTo('new@example.com')
    expect(confirm.subject).toBe(subjects.confirm)
    expect(linkParam(confirm, 'token')).toBe(res.emailVerificationToken)
    // Written before signup returns, so an approval that follows at once has
    // a row to clear rather than racing the insert.
    expect(
      await prisma.notification.count({
        where: { volunteerId: admin.id, type: 'new_volunteer_signup', entityId: res.id },
      }),
    ).toBe(1)
    expect(await prisma.session.count({ where: { tokenHash: hashToken(res.token) } })).toBe(1)
  })

  it('refuses duplicate, deleted and rejected-without-reapply emails, and rate limits', async () => {
    await createVolunteer({ email: 'taken@example.com' })
    await expect(anon().auth.signup(signupInput('taken@example.com'))).rejects.toMatchObject({
      message: 'Email already registered',
    })
    await createVolunteer({ email: 'gone@example.com', deletedAt: new Date() })
    await expect(anon().auth.signup(signupInput('gone@example.com'))).rejects.toMatchObject({
      message: expect.stringContaining('previously registered'),
    })
    const { createHash } = await import('node:crypto')
    await prisma.anonymisedEmail.create({
      data: { emailHash: createHash('sha256').update('rejected@example.com').digest('hex') },
    })
    await expect(anon().auth.signup(signupInput('rejected@example.com'))).rejects.toMatchObject({
      message: expect.stringContaining('previously rejected'),
    })
    await prisma.anonymisedEmail.create({
      data: {
        emailHash: createHash('sha256').update('allowed@example.com').digest('hex'),
        reapplyAllowedAt: new Date(),
      },
    })
    expect((await anon().auth.signup(signupInput('allowed@example.com'))).pending).toBe(true)
    denyNext()
    await expect(anon().auth.signup(signupInput('x@example.com'))).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
  })

  it('promotes bootstrapped admins and invitees only once they confirm their email', async () => {
    const inviter = await createAdmin()
    const invite = await createStaffInvite({
      email: 'inv@example.com',
      inviteToken: 't2',
      invitedById: inviter.id,
      expiresAt: new Date(Date.now() + 60_000),
    })
    for (const address of ['admin6@example.com', 'inv@example.com']) {
      // Signing up with a listed address proves nothing: the account waits like any other.
      const res = await anon().auth.signup(signupInput(address))
      expect(res.pending).toBe(true)
      expect(res.emailVerificationToken).toBeTruthy()
      expect(emails.lastTo(address).subject).toBe(subjects.confirm)
      expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: res.id } })).toMatchObject({
        isAdmin: false,
        approvalStatus: 'pending',
        emailConfirmed: false,
      })
      // Opened signed out, so the link proves the mailbox but not who signed up.
      expect(await anon().auth.verifyEmail({ token: res.emailVerificationToken! })).toEqual({
        success: true,
        requiresPasswordReset: true,
      })
      expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: res.id } })).toMatchObject({
        // The listed address becomes a global admin; the invitee joins the inviting chapter.
        isAdmin: address === 'admin6@example.com',
        ...(address === 'inv@example.com' && { nationalChapterId: invite.nationalChapterId }),
        approvalStatus: 'approved',
        emailConfirmed: true,
      })
      await vi.waitFor(() => expect(emails.lastTo(address).subject).toBe(subjects.welcome))
      expect(emails.lastTo(address).html).toContain('New Person')
    }
    expect(sentSubjects()).not.toContain(subjects.received)
    expect(await prisma.adminInvite.findUniqueOrThrow({ where: { id: invite.id } })).toMatchObject({
      status: 'accepted',
    })

    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: false },
    })
    const open = await anon().auth.signup(signupInput('open@example.com'))
    expect(open.pending).toBe(false)
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: open.id } })).approvalStatus,
    ).toBe('approved')
    expect(emails.last).toMatchObject({ to: 'open@example.com', subject: subjects.confirm })
    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: true },
    })
  })

  it('survives failures in the best-effort steps', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    vi.spyOn(prisma.platformSettings, 'upsert').mockRejectedValueOnce(
      new Error('settings') as never,
    )
    emails.failNext()
    vi.spyOn(prisma.volunteer, 'findMany').mockRejectedValueOnce(new Error('admins') as never)
    const res = await anon().auth.signup(signupInput('admin7@example.com'))
    expect(res.pending).toBe(true)
    await vi.waitFor(() => {
      expect(error).toHaveBeenCalledWith(expect.any(Error), '[SIGNUP]')
      expect(error).toHaveBeenCalledWith(expect.any(Error), '[SIGNUP NOTIFY]')
    })
    vi.restoreAllMocks()
  })
})

describe('auth.signup placement', () => {
  it("places a new volunteer in their country's chapter, with its group, and tells its staff", async () => {
    const chapter = await createChapter()
    const deputy = await createChapterDeputy(chapter)
    const admin = await createAdmin()
    const group = await createLocalGroup({
      country: chapter.country,
      nationalChapterId: chapter.id,
    })
    const res = await anon().auth.signup(
      signupInput('placed@example.com', { country: chapter.country, localGroup: group.name }),
    )
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: res.id } })).toMatchObject({
      country: chapter.country,
      nationalChapterId: chapter.id,
      localGroupId: group.id,
    })
    const alerted = (id: number) =>
      prisma.notification.count({ where: { volunteerId: id, type: 'new_volunteer_signup' } })
    expect(await alerted(deputy.id)).toBe(1)
    expect(await alerted(admin.id)).toBe(0)
  })

  it('puts someone from a country without a chapter, or Other, in the holding pool', async () => {
    const admin = await createAdmin()
    for (const [email, country] of [
      ['ghana@example.com', 'Ghana'],
      ['other@example.com', 'Other'],
    ]) {
      const res = await anon().auth.signup(signupInput(email, { country }))
      expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: res.id } })).toMatchObject({
        country,
        nationalChapterId: null,
      })
    }
    expect(
      await prisma.notification.count({
        where: { volunteerId: admin.id, type: 'new_volunteer_signup' },
      }),
    ).toBe(2)
  })

  it('refuses a country off the list, or a local group from elsewhere', async () => {
    await expect(
      anon().auth.signup(signupInput('atlantis@example.com', { country: 'Atlantis' })),
    ).rejects.toMatchObject({ message: 'Choose your country from the list' })
    const elsewhere = await createLocalGroup({ country: 'Germany' })
    await expect(
      anon().auth.signup(signupInput('mixed@example.com', { localGroup: elsewhere.name })),
    ).rejects.toMatchObject({ message: "Choose one of your country's local groups" })
    await expect(
      anon().auth.signup(
        signupInput('pooled@example.com', { country: 'Ghana', localGroup: elsewhere.name }),
      ),
    ).rejects.toMatchObject({ message: "Choose one of your country's local groups" })
  })
})

describe('sessions: logout, logoutOtherSessions, me', () => {
  it('logs out the current session, or all the others', async () => {
    const vol = await createVolunteer()
    const t1 = (await anon().auth.login({ email: vol.email!, password: TEST_PASSWORD })).token
    const t2 = (await anon().auth.login({ email: vol.email!, password: TEST_PASSWORD })).token
    await createApiToken(vol.id, { name: 'script', scopes: [], expiresAt: null })
    expect(await clientAs(vol, { token: t1 }).auth.logoutOtherSessions()).toEqual({
      message: 'Signed out of all other sessions',
    })
    expect(await prisma.session.count({ where: { volunteerId: vol.id } })).toBe(1)
    expect(await prisma.session.count({ where: { tokenHash: hashToken(t2) } })).toBe(0)
    // Other sessions include API tokens: signing out elsewhere ends those too.
    expect(await prisma.apiToken.count({ where: { volunteerId: vol.id } })).toBe(0)
    await expect(clientAs(vol, { token: null }).auth.logoutOtherSessions()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    })
    expect(await clientAs(vol, { token: null }).auth.logout()).toEqual({ message: 'Logged out' })
    expect(await clientAs(vol, { token: t1 }).auth.logout()).toEqual({ message: 'Logged out' })
    expect(await prisma.session.count({ where: { volunteerId: vol.id } })).toBe(0)
  })

  it('me returns the redacted profile with skills and endorsements', async () => {
    const skill = await createSkill()
    const endorser = await createVolunteer()
    const vol = await createVolunteer({ skills: { create: [{ skillId: skill.id }] } })
    await prisma.skillEndorsement.create({
      data: { volunteerId: vol.id, skillId: skill.id, endorsedById: endorser.id },
    })
    const me = await clientAs(vol).auth.me()
    expect(me.email).toBe(vol.email)
    expect(me.skills?.[0].id).toBe(skill.id)
    expect(me.endorsements?.[0].skillName).toBe(skill.name)
    expect(me.emailSuppressed).toBeNull()
    await prisma.volunteer.delete({ where: { id: vol.id } })
    await expect(clientAs(vol).auth.me()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('me says when mail to their address is held back by a bounce or complaint', async () => {
    const bounced = await createVolunteer({ email: 'me-bounced@example.com' })
    const complained = await createVolunteer({ email: 'me-complained@example.com' })
    await suppressAddresses(['ME-Bounced@example.com'], 'bounce', 'Permanent/General')
    await suppressAddresses(['me-complained@example.com'], 'complaint', 'abuse')
    onTestFinished(async () => {
      vi.unstubAllEnvs()
      // deleteAccount's tests count every suppression in the file's database.
      await prisma.emailSuppression.deleteMany({
        where: {
          emailHash: {
            in: ['me-bounced@example.com', 'me-complained@example.com'].map(suppressionKey),
          },
        },
      })
    })
    expect((await clientAs(bounced).auth.me()).emailSuppressed).toBe('bounce')
    expect((await clientAs(complained).auth.me()).emailSuppressed).toBe('complaint')
    // A lapsed complaint no longer holds mail back.
    await prisma.emailSuppression.updateMany({
      where: { emailHash: suppressionKey('me-complained@example.com') },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    expect((await clientAs(complained).auth.me()).emailSuppressed).toBeNull()
    // Without the key there is nothing to look up by, as in development.
    vi.stubEnv('EMAIL_HASH_SECRET', '')
    expect((await clientAs(bounced).auth.me()).emailSuppressed).toBeNull()
  })
})

describe('changePassword / changeEmail', () => {
  it('changes the password, invalidating other sessions', async () => {
    const vol = await createVolunteer()
    const old = (await anon().auth.login({ email: vol.email!, password: TEST_PASSWORD })).token
    await createApiToken(vol.id, { name: 'script', scopes: [], expiresAt: null })
    const c = clientAs(vol)
    await expect(
      c.auth.changePassword({ currentPassword: 'wrong', newPassword: 'another-long-one' }),
    ).rejects.toMatchObject({ message: 'Current password is incorrect' })
    denyNext()
    await expect(
      c.auth.changePassword({ currentPassword: TEST_PASSWORD, newPassword: 'another-long-one' }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
    const res = await c.auth.changePassword({
      currentPassword: TEST_PASSWORD,
      newPassword: 'another-long-one',
    })
    expect(res.message).toBe('Password changed successfully')
    expect(await prisma.session.count({ where: { tokenHash: hashToken(old) } })).toBe(0)
    // Only the fresh session handed back survives.
    expect(res.token).toBeTruthy()
    expect(await prisma.session.count({ where: { volunteerId: vol.id } })).toBe(1)
    expect(await prisma.apiToken.count({ where: { volunteerId: vol.id } })).toBe(0)
    expect(
      (await anon().auth.login({ email: vol.email!, password: 'another-long-one' })).token,
    ).toBeTruthy()
    const noPw = await createVolunteer({ passwordHash: null })
    await expect(
      clientAs(noPw).auth.changePassword({ currentPassword: 'x', newPassword: 'another-long-one' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('changes the email after re-verifying it', async () => {
    const vol = await createVolunteer()
    await createVolunteer({ email: 'taken2@example.com' })
    const c = clientAs(vol)
    await expect(
      c.auth.changeEmail({ newEmail: 'x@example.com', password: 'wrong' }),
    ).rejects.toMatchObject({ message: 'Password is incorrect' })
    await expect(
      c.auth.changeEmail({ newEmail: 'Taken2@example.com', password: TEST_PASSWORD }),
    ).rejects.toMatchObject({ message: expect.stringContaining('already registered') })
    const res = await c.auth.changeEmail({
      newEmail: ' Fresh@Example.com ',
      password: TEST_PASSWORD,
    })
    expect(res.emailVerificationToken).toBeTruthy()
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: vol.id } })).toMatchObject({
      email: 'fresh@example.com',
      emailConfirmed: false,
    })
    expect(emails.last).toMatchObject({ to: 'fresh@example.com', subject: subjects.confirm })
    const noPw = await createVolunteer({ passwordHash: null })
    await expect(
      clientAs(noPw).auth.changeEmail({ newEmail: 'y@example.com', password: 'x' }),
    ).rejects.toMatchObject({ message: expect.stringContaining('without a password') })
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    emails.failNext()
    await c.auth.changeEmail({ newEmail: 'again@example.com', password: TEST_PASSWORD })
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.any(Error), '[CHANGE_EMAIL]'))
  })

  it('rations email changes to three a day per account, and refuses a malformed address', async () => {
    const vol = await createVolunteer()
    const c = clientAs(vol)
    await expect(
      c.auth.changeEmail({ newEmail: 'not an address', password: TEST_PASSWORD }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    // Refused attempts cost nothing.
    await expect(
      c.auth.changeEmail({ newEmail: 'r0@example.com', password: 'wrong' }),
    ).rejects.toMatchObject({ message: 'Password is incorrect' })

    for (const n of [1, 2, 3]) {
      await c.auth.changeEmail({ newEmail: `r${n}@example.com`, password: TEST_PASSWORD })
    }
    await vi.waitFor(() => expect(emails.sent.length).toBe(3))
    const sent = emails.sent.length
    await expect(
      c.auth.changeEmail({ newEmail: 'r4@example.com', password: TEST_PASSWORD }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: expect.stringContaining('3') })
    expect(emails.sent).toHaveLength(sent)
    expect((await prisma.volunteer.findUniqueOrThrow({ where: { id: vol.id } })).email).toBe(
      'r3@example.com',
    )

    // A day on, the window starts again.
    await prisma.volunteer.update({
      where: { id: vol.id },
      data: { emailChangeWindowStart: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    await c.auth.changeEmail({ newEmail: 'r5@example.com', password: TEST_PASSWORD })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: vol.id } })).toMatchObject({
      email: 'r5@example.com',
      emailChangeCount: 1,
    })

    denyNext()
    await expect(
      c.auth.changeEmail({ newEmail: 'r6@example.com', password: TEST_PASSWORD }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
  })
})

describe('forgotPassword / resetPassword', () => {
  it('issues a reset token only for live accounts and resets with it once', async () => {
    const vol = await createVolunteer()
    const okMsg = "If an account exists with this email, you'll receive a reset link."
    expect(await anon().auth.forgotPassword({ email: 'nobody@example.com' })).toEqual({
      message: okMsg,
    })
    const res = await anon().auth.forgotPassword({ email: vol.email!.toUpperCase() })
    expect(res._devResetToken).toBeTruthy()
    expect(emails.last).toMatchObject({ to: vol.email, subject: subjects.reset })
    // A second request supersedes the first token.
    const res2 = await anon().auth.forgotPassword({ email: vol.email! })
    await expect(
      anon().auth.resetPassword({
        token: res._devResetToken as string,
        newPassword: 'brand-new-pass',
      }),
    ).rejects.toMatchObject({ message: 'Invalid or expired reset token' })
    const session = (await anon().auth.login({ email: vol.email!, password: TEST_PASSWORD })).token
    expect(
      await anon().auth.resetPassword({
        token: res2._devResetToken as string,
        newPassword: 'brand-new-pass',
      }),
    ).toMatchObject({ message: expect.stringContaining('Password reset successful') })
    expect(await prisma.session.count({ where: { tokenHash: hashToken(session) } })).toBe(0)
    expect(
      (await anon().auth.login({ email: vol.email!, password: 'brand-new-pass' })).token,
    ).toBeTruthy()
    await expect(
      anon().auth.resetPassword({
        token: res2._devResetToken as string,
        newPassword: 'brand-new-pass',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    denyNext()
    await expect(anon().auth.forgotPassword({ email: vol.email! })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
    denyNext()
    await expect(
      anon().auth.resetPassword({ token: 'x', newPassword: 'brand-new-pass' }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
  })
})

describe('an address whose account was merged into another', () => {
  it('says so, and where to get help, wherever it is used to sign in or up', async () => {
    const kept = await createVolunteer({ email: 'kept@example.org' })
    const merged = await createVolunteer({ email: 'absorbed@example.org' })
    await mergeAccounts(kept.id, merged.id, kept.id)
    const said = { code: 'FORBIDDEN', message: MERGED_ACCOUNT_MESSAGE }

    await expect(
      anon().auth.login({ email: 'Absorbed@example.org', password: TEST_PASSWORD }),
    ).rejects.toMatchObject(said)
    google.accept('absorbed', { email: 'absorbed@example.org', name: 'Absorbed' })
    await expect(anon().auth.google({ credential: 'absorbed' })).rejects.toMatchObject(said)
    await expect(
      anon().auth.signup({
        name: 'Again',
        email: 'absorbed@example.org',
        password: 'a-long-password',
        bio: 'A biography that is comfortably long enough',
        country: 'UK',
        availabilityHoursPerWeek: 2,
        applicationMessage: 'I would like to help',
        consentMakeProfileVisibleInDirectory: true,
        consentContactableByProjectOwners: true,
      }),
    ).rejects.toMatchObject(said)
    const { email: _e, password: _p, name: _n, ...form } = signupInput('unused@example.com')
    await expect(
      anon().auth.completeGoogleSignup({ ...form, credential: 'absorbed' }),
    ).rejects.toMatchObject(said)
    expect(MERGED_ACCOUNT_MESSAGE).toContain('tech-support@pauseai.info')
    expect(MERGED_ACCOUNT_MESSAGE).not.toMatch(/•/)
    // An unknown address is still just a wrong sign-in.
    await expect(
      anon().auth.login({ email: 'nobody@example.org', password: TEST_PASSWORD }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })
})

describe('a suspended account and its emailed links', () => {
  it('gets no reset or confirmation email, and its links do nothing', async () => {
    const vol = await createVolunteer({ emailConfirmed: false })
    const reset = await anon().auth.forgotPassword({ email: vol.email! })
    const verify = await prisma.emailVerificationToken.create({
      data: {
        volunteerId: vol.id,
        token: `tok-paused-${vol.id}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
    await prisma.volunteer.update({ where: { id: vol.id }, data: { suspendedAt: new Date() } })
    const sent = emails.sent.length

    expect(await anon().auth.forgotPassword({ email: vol.email! })).toEqual({
      message: "If an account exists with this email, you'll receive a reset link.",
    })
    expect(await anon().auth.resendVerification({ email: vol.email! })).toMatchObject({
      message: expect.any(String),
    })
    expect(emails.sent.length).toBe(sent)
    await expect(
      anon().auth.resetPassword({
        token: reset._devResetToken as string,
        newPassword: 'brand-new-pass',
      }),
    ).rejects.toMatchObject({ message: 'Invalid or expired reset token' })
    await expect(anon().auth.verifyEmail({ token: verify.token })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: SUSPENDED_MESSAGE,
    })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: vol.id } })).toMatchObject({
      emailConfirmed: false,
    })
    expect(
      await prisma.emailVerificationToken.findUniqueOrThrow({ where: { id: verify.id } }),
    ).toMatchObject({ usedAt: null })
  })
})

describe('verifyEmail / resendVerification', () => {
  const tokenFor = async (volunteerId: number, over: Record<string, unknown> = {}) =>
    prisma.emailVerificationToken.create({
      data: {
        volunteerId,
        token: `tok-${volunteerId}-${Math.random()}`,
        expiresAt: new Date(Date.now() + 60_000),
        ...over,
      },
    })

  it('confirms the email and sends the right follow-up', async () => {
    await expect(anon().auth.verifyEmail({ token: 'nope' })).rejects.toMatchObject({
      message: 'Invalid or expired confirmation link',
    })
    const pending = await createVolunteer({ approvalStatus: 'pending', emailConfirmed: false })
    const used = await tokenFor(pending.id, { usedAt: new Date() })
    await expect(anon().auth.verifyEmail({ token: used.token })).rejects.toMatchObject({
      message: expect.stringContaining('already been used'),
    })
    const expired = await tokenFor(pending.id, { expiresAt: new Date(Date.now() - 1) })
    await expect(anon().auth.verifyEmail({ token: expired.token })).rejects.toMatchObject({
      message: expect.stringContaining('expired'),
    })

    const t = await tokenFor(pending.id)
    expect(await anon().auth.verifyEmail({ token: t.token })).toEqual({
      success: true,
      requiresPasswordReset: false,
    })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: pending.id } })).emailConfirmed,
    ).toBe(true)
    await vi.waitFor(() =>
      expect(emails.last).toMatchObject({ to: pending.email, subject: subjects.received }),
    )
    expect(emails.last.html).toContain(pending.name)

    const approved = await createVolunteer({ emailConfirmed: false })
    await anon().auth.verifyEmail({ token: (await tokenFor(approved.id)).token })
    await vi.waitFor(() =>
      expect(emails.last).toMatchObject({ to: approved.email, subject: subjects.approved }),
    )
    expect(emails.last.html).toContain(approved.name)

    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: false },
    })
    const open = await createVolunteer({ emailConfirmed: false })
    await anon().auth.verifyEmail({ token: (await tokenFor(open.id)).token })
    await vi.waitFor(() =>
      expect(emails.last).toMatchObject({ to: open.email, subject: subjects.welcome }),
    )
    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: true },
    })

    // Already confirmed, or a status that gets no email: nothing more is sent.
    const already = await createVolunteer({ emailConfirmed: true })
    await anon().auth.verifyEmail({ token: (await tokenFor(already.id)).token })
    const rejected = await createVolunteer({ emailConfirmed: false, approvalStatus: 'rejected' })
    await anon().auth.verifyEmail({ token: (await tokenFor(rejected.id)).token })
    expect(sentSubjects().filter((x) => x === subjects.received)).toHaveLength(1)
  })

  it('locks out whoever pre-registered a listed address when its owner confirms it', async () => {
    // Anyone can sign up with an address they do not own. The owner, expecting mail
    // from Action Hub, clicks the link from their own browser, signed out.
    const squatted = await createVolunteer({
      email: 'admin14@example.com',
      approvalStatus: 'pending',
      emailConfirmed: false,
    })
    const attacker = await anon().auth.login({
      email: 'admin14@example.com',
      password: TEST_PASSWORD,
    })
    const t = await tokenFor(squatted.id)
    expect(await anon().auth.verifyEmail({ token: t.token })).toEqual({
      success: true,
      requiresPasswordReset: true,
    })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: squatted.id } })).toMatchObject({
      isAdmin: true,
      passwordHash: null,
    })
    expect(await prisma.session.count({ where: { volunteerId: squatted.id } })).toBe(0)
    expect(attacker.token).toBeTruthy()
    await expect(
      anon().auth.login({ email: 'admin14@example.com', password: TEST_PASSWORD }),
    ).rejects.toBeDefined()
  })

  it('keeps the password when the link is opened while signed in to the account', async () => {
    const invitee = await createVolunteer({
      email: 'admin15@example.com',
      approvalStatus: 'pending',
      emailConfirmed: false,
    })
    const t = await tokenFor(invitee.id)
    expect(await clientAs(invitee).auth.verifyEmail({ token: t.token })).toEqual({
      success: true,
      requiresPasswordReset: false,
    })
    const res = await anon().auth.login({ email: 'admin15@example.com', password: TEST_PASSWORD })
    expect(res.token).toBeTruthy()
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: invitee.id } })).toMatchObject({
      isAdmin: true,
    })
  })

  it('does not confirm an address that was changed while the link was being verified', async () => {
    // The applicant owns the inbox for their own signup address and so holds a valid
    // token; they fire the confirmation and a changeEmail to an invited address at
    // once. Whatever the interleaving, the invited address must stay unconfirmed.
    const inviter = await createAdmin()
    await createStaffInvite({
      email: 'target@example.com',
      inviteToken: 't-race',
      invitedById: inviter.id,
      expiresAt: new Date(Date.now() + 60_000),
    })
    const vol = await createVolunteer({ approvalStatus: 'pending', emailConfirmed: false })
    const t = await tokenFor(vol.id)
    const realTx = prisma.$transaction.bind(prisma) as (fn: unknown) => Promise<unknown>
    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (fn: unknown) => {
      await clientAs(vol).auth.changeEmail({
        newEmail: 'target@example.com',
        password: TEST_PASSWORD,
      })
      return realTx(fn)
    })
    await expect(anon().auth.verifyEmail({ token: t.token })).rejects.toMatchObject({
      message: expect.stringContaining('already been used'),
    })
    vi.restoreAllMocks()
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: vol.id } })).toMatchObject({
      email: 'target@example.com',
      emailConfirmed: false,
      isAdmin: false,
    })
    const res = await anon().auth.login({ email: 'target@example.com', password: TEST_PASSWORD })
    expect(res.wasPromoted).toBe(false)
  })

  it('logs email failures and settings lookup failures on verify', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    const v1 = await createVolunteer({ emailConfirmed: false })
    vi.spyOn(prisma.platformSettings, 'upsert').mockRejectedValueOnce(new Error('db') as never)
    emails.failNext()
    await anon().auth.verifyEmail({ token: (await tokenFor(v1.id)).token })
    const v2 = await createVolunteer({ emailConfirmed: false, approvalStatus: 'pending' })
    emails.failNext()
    await anon().auth.verifyEmail({ token: (await tokenFor(v2.id)).token })
    const promoted = await createVolunteer({ email: 'admin11@example.com', emailConfirmed: false })
    emails.failNext()
    await anon().auth.verifyEmail({ token: (await tokenFor(promoted.id)).token })
    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: false },
    })
    const v3 = await createVolunteer({ emailConfirmed: false })
    emails.failNext()
    await anon().auth.verifyEmail({ token: (await tokenFor(v3.id)).token })
    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: true },
    })
    await vi.waitFor(() =>
      expect(error.mock.calls.filter((c) => c[1] === '[VERIFY_EMAIL]')).toHaveLength(4),
    )
    vi.restoreAllMocks()
  })

  it('resends a confirmation for unconfirmed accounts only', async () => {
    const okMsg = 'If that email is registered and unconfirmed, a new link has been sent.'
    expect(await anon().auth.resendVerification({})).toEqual({ message: okMsg })
    expect(await anon().auth.resendVerification({ email: 'nobody@example.com' })).toEqual({
      message: okMsg,
    })
    const confirmed = await createVolunteer()
    expect(await anon().auth.resendVerification({ email: confirmed.email! })).toEqual({
      message: okMsg,
    })
    const unconfirmed = await createVolunteer({ emailConfirmed: false })
    const res = await clientAs(unconfirmed).auth.resendVerification({})
    expect(res.emailVerificationToken).toBeTruthy()
    await vi.waitFor(() =>
      expect(emails.last).toMatchObject({ to: unconfirmed.email, subject: subjects.confirm }),
    )
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    emails.failNext()
    await anon().auth.resendVerification({ email: unconfirmed.email! })
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.any(Error), '[RESEND_VERIFICATION]'),
    )
    denyNext()
    await expect(anon().auth.resendVerification({})).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
  })

  it('a resend retires the old token and the new one confirms', async () => {
    const signup = await anon().auth.signup(signupInput('resend@example.com'))
    const oldToken = signup.emailVerificationToken!
    const me = await prisma.volunteer.findUniqueOrThrow({ where: { id: signup.id } })
    const resent = await clientAs(me).auth.resendVerification({})
    expect(resent.emailVerificationToken).toBeTruthy()
    await expect(anon().auth.verifyEmail({ token: oldToken })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    await expect(
      anon().auth.verifyEmail({ token: resent.emailVerificationToken! }),
    ).resolves.toBeTruthy()
  })

  it('confirms an email whose account an admin approved first', async () => {
    const signup = await anon().auth.signup(signupInput('early@example.com'))
    await prisma.volunteer.update({
      where: { id: signup.id },
      data: { approvalStatus: 'approved' },
    })
    await expect(
      anon().auth.verifyEmail({ token: signup.emailVerificationToken! }),
    ).resolves.toBeTruthy()
  })
})

describe('deleteAccount and chapters', () => {
  it("asks an ownerless project's chapter staff to find it a new owner", async () => {
    const chapter = await createChapter()
    const deputy = await createChapterDeputy(chapter)
    const admin = await createAdmin()
    const me = await createMember(chapter)
    const mine = await createProject({
      assigneeId: me.id,
      status: 'in_progress',
      nationalChapterId: chapter.id,
    })
    await clientAs(me).auth.deleteAccount({ password: TEST_PASSWORD })
    const told = (id: number) =>
      prisma.notification.findFirst({ where: { volunteerId: id, type: 'account_deleted_impact' } })
    expect(await told(deputy.id)).toMatchObject({ body: `'${mine.title}' needs a new owner.` })
    expect(await told(admin.id)).toBeNull()
  })
})

/** Every text, varchar and jsonb column in the database that holds `value`, as `table.column`. */
async function columnsHolding(value: string): Promise<string[]> {
  const columns = await prisma.$queryRaw<Array<{ table_name: string; column_name: string }>>`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND data_type IN ('text', 'character varying', 'jsonb', 'ARRAY')
  `
  const found: string[] = []
  for (const { table_name, column_name } of columns) {
    const [{ n }] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM "${table_name}" WHERE "${column_name}"::text ILIKE $1`,
      `%${value}%`,
    )
    if (n) found.push(`${table_name}.${column_name}`)
  }
  return found
}

describe('deleteAccount', () => {
  it('leaves their address and name nowhere it put them: their account, their deletion request, and the notifications about it', async () => {
    const name = 'Ottoline Quarrington'
    const email = 'ottoline.quarrington@example.com'
    const me = await createVolunteer({
      name,
      email,
      applicationMessage: `I'm ${name}, write to ${email}`,
      applicationAdminNotes: `${name} seemed keen`,
      applicationApplicantNotes: `Reach me at ${email}`,
      suspensionReason: `${name} was rude`,
      contactPreference: 'signal',
      timeZone: 'Europe/Berlin',
    })
    const owner = await createVolunteer()
    const project = await createProject({ assigneeId: owner.id, status: 'in_progress' })
    await createQuickTask({
      contextProjectId: project.id,
      assigneeId: me.id,
      status: 'in_progress',
    })
    await createProject({ assigneeId: me.id, status: 'in_progress' })

    await clientAs(me).auth.deleteAccount({ password: TEST_PASSWORD })

    expect(await columnsHolding(email)).toEqual([])
    expect(await columnsHolding(name)).toEqual([])
    expect(
      await prisma.volunteer.findUniqueOrThrow({
        where: { id: me.id },
        select: { contactPreference: true, timeZone: true },
      }),
    ).toEqual({ contactPreference: null, timeZone: null })
    await vi.waitFor(() => expect(emails.lastTo(owner.email!).html).not.toContain(name))
  })

  it('takes them off Global Onboarding, with the Luma address they gave', async () => {
    const me = await createOnboardingMember('DEPUTY')
    await prisma.onboardingMember.update({
      where: { volunteerId: me.id },
      data: { lumaEmail: 'own@luma.test', pendingLumaEmail: 'new@luma.test' },
    })
    const past = await prisma.onboardingCall.create({
      data: {
        name: 'Call A',
        startsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        hostId: me.id,
        actionToken: 'past-call-token',
        lumaHostEmail: 'own@luma.test',
      },
    })
    const coming = await prisma.onboardingCall.create({
      data: {
        name: 'Call B',
        startsAt: new Date(Date.now() + 20 * 60 * 1000),
        hostId: me.id,
        actionToken: 'coming-call-token',
        lumaHostEmail: 'own@luma.test',
        lumaStale: false,
      },
    })
    await clientAs(me).auth.deleteAccount({ password: TEST_PASSWORD })
    expect(await prisma.onboardingMember.findUnique({ where: { volunteerId: me.id } })).toBeNull()
    const row = (id: number) => prisma.onboardingCall.findUniqueOrThrow({ where: { id } })
    // With no Luma event to take them off, the address is simply forgotten; one with an event
    // is left for the hourly job, which takes it off the event first.
    expect((await row(past.id)).lumaHostEmail).toBeNull()
    // Freed now, as it may start before the hourly job would free it; the job then takes the
    // address they were added under off its Luma event.
    expect(await row(coming.id)).toMatchObject({
      hostId: null,
      lumaHostEmail: 'own@luma.test',
      lumaStale: true,
    })
    await prisma.onboardingCall.deleteMany({ where: { id: { in: [past.id, coming.id] } } })
  })

  it('keeps the suppression of an address the account never confirmed', async () => {
    const squatter = await createVolunteer({ emailConfirmed: false })
    await suppressAddresses([squatter.email!], 'complaint', 'abuse')
    await clientAs(squatter).auth.deleteAccount({ password: TEST_PASSWORD })
    expect(await prisma.emailSuppression.count()).toBe(1)
    await prisma.emailSuppression.deleteMany()
  })

  it('requires the password when one is set, scrubs the account, and warns affected owners and admins', async () => {
    const me = await createVolunteer({ name: 'Leaver' })
    const owner = await createVolunteer()
    const noEmailOwner = await createVolunteer({ email: null })
    const admin = await createAdmin()
    const p1 = await createProject({ assigneeId: owner.id, status: 'in_progress' })
    const p2 = await createProject({ assigneeId: noEmailOwner.id, status: 'in_progress' })
    await createQuickTask({ contextProjectId: p1.id, assigneeId: me.id, status: 'in_progress' })
    await createQuickTask({ contextProjectId: p1.id, assigneeId: me.id, status: 'in_progress' })
    await createQuickTask({ contextProjectId: p2.id, assigneeId: me.id, status: 'in_progress' })
    await createQuickTask({ contextProjectId: p1.id, assigneeId: me.id, status: 'completed' })
    const mine = await createProject({ assigneeId: me.id, status: 'in_progress' })
    await createProject({ assigneeId: me.id, status: 'completed' })

    await suppressAddresses([me.email!], 'complaint', 'abuse')
    await suppressAddresses(['someone-else@example.com'], 'complaint', 'abuse')
    const c = clientAs(me)
    await expect(c.auth.deleteAccount({})).rejects.toMatchObject({
      message: 'Password is incorrect',
    })
    await expect(c.auth.deleteAccount({ password: 'wrong' })).rejects.toMatchObject({
      message: 'Password is incorrect',
    })
    expect((await c.auth.deleteAccount({ password: TEST_PASSWORD })).message).toContain('deleted')

    const row = await prisma.volunteer.findUniqueOrThrow({ where: { id: me.id } })
    expect(row).toMatchObject({ name: '[Deleted User]', email: null, passwordHash: null })
    expect(row.deletedAt).not.toBeNull()
    expect(await prisma.deletionRequest.count({ where: { volunteerId: me.id } })).toBe(1)
    expect(await prisma.session.count({ where: { volunteerId: me.id } })).toBe(0)
    // Their suppression goes with the account; nobody else's does.
    expect(await prisma.emailSuppression.findMany({ select: { emailHash: true } })).toEqual([
      { emailHash: suppressionKey('someone-else@example.com') },
    ])

    const ownerNotes = await prisma.notification.findMany({
      where: { volunteerId: owner.id, type: 'account_deleted_impact' },
    })
    expect(ownerNotes.map((n) => n.body)).toEqual([`2 tasks in '${p1.title}' need a new assignee.`])
    expect(
      await prisma.notification.count({
        where: { volunteerId: noEmailOwner.id, type: 'account_deleted_impact' },
      }),
    ).toBe(1)
    expect(
      await prisma.notification.findFirst({
        where: { volunteerId: admin.id, type: 'account_deleted_impact' },
      }),
    ).toMatchObject({ body: `'${mine.title}' needs a new owner.` })
    const sent = emails.sent.map((e) => e.to)
    expect(sent).toEqual(expect.arrayContaining([owner.email, admin.email]))
    expect(sent).not.toContain(null)
  })

  it('gives each affected project its own Inbox row, with one email for them all', async () => {
    const me = await createVolunteer({ passwordHash: null, name: 'Leaver' })
    const owner = await createVolunteer()
    const a = await createProject({ assigneeId: owner.id, status: 'in_progress' })
    const b = await createProject({ assigneeId: owner.id, status: 'in_progress' })
    await createQuickTask({ contextProjectId: a.id, assigneeId: me.id, status: 'in_progress' })
    await createQuickTask({ contextProjectId: b.id, assigneeId: me.id, status: 'in_progress' })
    await clientAs(me).auth.deleteAccount({})
    const rows = await prisma.notification.findMany({
      where: { volunteerId: owner.id, type: 'account_deleted_impact' },
    })
    expect(rows.map((n) => n.link).sort()).toEqual(
      [`/projects/${a.id}`, `/projects/${b.id}`].sort(),
    )
    await vi.waitFor(() => expect(emails.to(owner.email!)).toHaveLength(1))
    expect(emails.lastTo(owner.email!).html).toContain(b.title)
  })

  it('deletes a passwordless account without a password, and one with nothing to notify', async () => {
    const me = await createVolunteer({ passwordHash: null })
    expect((await clientAs(me).auth.deleteAccount({})).message).toContain('deleted')
    expect(emails.sent).toEqual([])
  })

  it('logs notification failures during deletion', async () => {
    const me = await createVolunteer({ passwordHash: null })
    const owner = await createVolunteer()
    const p = await createProject({ assigneeId: owner.id })
    await createQuickTask({ contextProjectId: p.id, assigneeId: me.id })
    await createProject({ assigneeId: me.id })
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    vi.spyOn(prisma.notification, 'createManyAndReturn').mockRejectedValue(new Error('db') as never)
    emails.failAll()
    await clientAs(me).auth.deleteAccount({})
    expect(error).toHaveBeenCalledWith(expect.any(Error), '[NOTIFY ERROR]')
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.any(Error), '[EMAIL ERROR]'))
    vi.restoreAllMocks()
  })
})

describe('google sign-in (stubbed)', () => {
  it('reports the stub client config', async () => {
    expect(await anon().auth.googleClientId()).toEqual({
      clientId: 'test-google-client',
      stub: true,
    })
  })

  it('signs in existing accounts, and hands new ones to the signup form', async () => {
    const existing = await createVolunteer({ email: 'g@example.com', emailConfirmed: false })
    const earlier = await anon().auth.login({ email: 'g@example.com', password: TEST_PASSWORD })
    const res = await anon().auth.google({ stub: true, email: 'g@example.com', name: 'Ignored' })
    // Whoever set the password on the unconfirmed account is not known to be this person.
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: existing.id } })).toMatchObject({
      emailConfirmed: true,
      passwordHash: null,
    })
    expect(await prisma.session.count({ where: { tokenHash: hashToken(earlier.token) } })).toBe(0)

    const confirmed = await createVolunteer({ email: 'g2@example.com' })
    await anon().auth.google({ stub: true, email: 'g2@example.com' })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: confirmed.id } })).passwordHash,
    ).toBeTruthy()
    expect(res).toMatchObject({
      isNewUser: false,
      isPending: false,
      name: existing.name,
      wasPromoted: false,
    })
    expect(res.token).toBeTruthy()
    const fresh = await anon().auth.google({ stub: true })
    expect(fresh).toEqual({
      token: null,
      wasPromoted: false,
      isNewUser: true,
      isPending: true,
      name: 'Stub User',
      email: 'stub@example.com',
    })
    // Promotion on Google login via invite.
    const inviter = await createSuperAdmin()
    await createStaffInvite({
      email: 'g@example.com',
      inviteToken: 'g1',
      invitedById: inviter.id,
      expiresAt: new Date(Date.now() + 60_000),
    })
    expect((await anon().auth.google({ stub: true, email: 'g@example.com' })).wasPromoted).toBe(
      true,
    )
    // A real credential path goes through the verifier.
    await expect(anon().auth.google({ credential: 'bad' })).rejects.toMatchObject({
      message: 'Invalid Google token',
    })
    google.accept('good', { email: 'real@example.com', name: 'Real' })
    expect((await anon().auth.google({ credential: 'good' })).isNewUser).toBe(true)
    denyNext()
    await expect(anon().auth.google({ stub: true })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
  })

  it('refuses a suspended account before Google changes anything about it', async () => {
    const paused = await createVolunteer({
      email: 'paused@example.com',
      emailConfirmed: false,
      suspendedAt: new Date(),
    })
    google.accept('paused', { email: 'paused@example.com', name: 'Paused' })
    await expect(anon().auth.google({ credential: 'paused' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: SUSPENDED_MESSAGE,
    })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: paused.id } })).toMatchObject({
      emailConfirmed: false,
      passwordHash: paused.passwordHash,
    })
  })

  it('matches and stores a mixed-case Google address in lowercase', async () => {
    const existing = await createVolunteer({ email: 'jane.doe@example.com' })
    google.accept('mixed', { email: 'Jane.Doe@Example.com', name: 'Jane' })
    expect(await anon().auth.google({ credential: 'mixed' })).toMatchObject({
      isNewUser: false,
      name: existing.name,
      email: 'jane.doe@example.com',
    })

    const { email: _e, password: _p, name: _n, ...form } = signupInput('unused@example.com')
    google.accept('mixed-new', { email: ' New.Person@Example.com', name: 'New' })
    await anon().auth.completeGoogleSignup({ ...form, credential: 'mixed-new' })
    expect(await prisma.volunteer.count({ where: { email: 'new.person@example.com' } })).toBe(1)
  })

  it('completes a Google signup into a pending application (or straight to admin)', async () => {
    const { email: _e, password: _p, name: _n, ...form } = signupInput('unused@example.com')
    const res = await anon().auth.completeGoogleSignup({
      ...form,
      stub: true,
      skillIds: [(await createSkill()).id],
    })
    expect(res).toMatchObject({ pending: true, wasPromoted: false, name: 'Stub User' })
    const row = await prisma.volunteer.findFirstOrThrow({ where: { email: 'stub@example.com' } })
    expect(row).toMatchObject({
      emailConfirmed: true,
      approvalStatus: 'pending',
      passwordHash: null,
    })
    expect(emails.last).toMatchObject({ to: 'stub@example.com', subject: subjects.received })
    expect(emails.last.html).toContain('Stub User')
    await expect(anon().auth.completeGoogleSignup({ ...form, stub: true })).rejects.toMatchObject({
      message: 'Email already registered',
    })
    await prisma.volunteer.update({ where: { id: row.id }, data: { deletedAt: new Date() } })
    await expect(anon().auth.completeGoogleSignup({ ...form, stub: true })).rejects.toMatchObject({
      message: expect.stringContaining('previously registered'),
    })

    await expect(
      anon().auth.completeGoogleSignup({ ...form, credential: 'bad' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    google.accept('good', { email: 'admin8@example.com', name: 'Boot' })
    const boot = await anon().auth.completeGoogleSignup({ ...form, credential: 'good' })
    expect(boot).toMatchObject({ pending: false, wasPromoted: true })
    expect(emails.last).toMatchObject({ to: 'admin8@example.com', subject: subjects.welcome })
    expect(emails.last.html).toContain('Boot')
    denyNext()
    await expect(anon().auth.completeGoogleSignup({ ...form, stub: true })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
  })

  it('logs email failures and tolerates bootstrap failures on Google signup', async () => {
    const { email: _e, password: _p, name: _n, ...form } = signupInput('unused@example.com')
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger)
    // A listed admin email whose bootstrap fails lands as pending.
    google.accept('good', { email: 'admin9@example.com', name: 'F' })
    emails.failNext()
    vi.spyOn(prisma.volunteer, 'updateMany').mockRejectedValueOnce(new Error('boot') as never)
    expect((await anon().auth.completeGoogleSignup({ ...form, credential: 'good' })).pending).toBe(
      true,
    )
    google.accept('good', { email: 'admin10@example.com', name: 'F' })
    emails.failNext()
    await anon().auth.completeGoogleSignup({ ...form, credential: 'good' })
    await vi.waitFor(() =>
      expect(error.mock.calls.filter((c) => c[1] === '[GOOGLE_SIGNUP]')).toHaveLength(2),
    )
    vi.restoreAllMocks()
  })
})
