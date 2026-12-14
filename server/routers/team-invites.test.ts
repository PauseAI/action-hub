import { describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { createSession, hashEmail, promoteIfEntitled } from '@/lib/auth'
import {
  acceptTeamInvite,
  acceptTeamInvites,
  inviteAwaitsAddress,
  inviteToTeam,
  parseInviteEmails,
} from '@/lib/team-invites'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createMember,
  createProject,
  createTeam,
  createVolunteer,
  TEST_PASSWORD,
} from '@/test/factories'
import { anon, clientAs } from '@/test/rpc'
import { emails, linkParam } from '@/test/fakes/email'
import { rateLimit } from '@/test/fakes/rate-limit'

const subjects = {
  confirm: 'Welcome to Action Hub: please confirm your email',
  invite: (by: string, team: string) => `${by} invited you to join ${team} on Action Hub`,
  invited: (by: string, team: string) => `${by} invited you to join ${team}`,
}

/** The confirmation link sent to `address`, once its email has gone. */
const tokenFor = (address: string) =>
  vi.waitFor(() =>
    linkParam(emails.to(address).find((e) => e.subject === subjects.confirm)!, 'token'),
  )
/** The team invite email sent to `address`, once it has gone. */
const inviteTo = (address: string) =>
  vi.waitFor(() => {
    const sent = emails.to(address).find((e) => e.subject.includes('invited you to join'))
    if (!sent) throw new Error(`no invite to ${address} yet`)
    return sent
  })

const signupInput = (email: string) => ({
  name: 'Invited Person',
  email,
  password: 'a-long-password',
  bio: 'A biography that is comfortably over twenty characters',
  country: 'UK',
  availabilityHoursPerWeek: 4,
  applicationMessage: 'An application message that is long enough to pass',
})

/** A team with a leader, a deputy, a plain member and one open project. */
async function setup() {
  const chapter = await createChapter()
  const team = await createTeam({ name: 'Comms', nationalChapterId: chapter.id })
  const [leader, deputy, member] = [
    await createMember(chapter, { name: 'Lee Leader' }),
    await createMember(chapter, { name: 'Dee Deputy' }),
    await createMember(chapter),
  ]
  await prisma.teamMembership.createMany({
    data: [
      { teamId: team.id, volunteerId: leader.id, role: 'leader' },
      { teamId: team.id, volunteerId: deputy.id, role: 'deputy' },
      { teamId: team.id, volunteerId: member.id },
    ],
  })
  const project = await createProject({
    title: 'Summit press',
    teamId: team.id,
    nationalChapterId: chapter.id,
    status: 'in_progress',
  })
  return { chapter, team, leader, deputy, member, project }
}

const membership = (teamId: number, volunteerId: number) =>
  prisma.teamMembership.findUnique({ where: { teamId_volunteerId: { teamId, volunteerId } } })
const interest = (workItemId: number, volunteerId: number) =>
  prisma.workItemInterest.findUnique({
    where: { volunteerId_workItemId: { volunteerId, workItemId } },
  })

describe('parseInviteEmails', () => {
  it('reads addresses out of pasted text, once each, and names what is not one', () => {
    expect(
      parseInviteEmails('Alex Smith <Alex@Example.com>; sam@example.org\nSAM@example.org, x@y bob'),
    ).toEqual({ emails: ['alex@example.com', 'sam@example.org'], invalid: ['x@y'] })
  })
})

describe('teams.invite', () => {
  it('lets a deputy invite someone new, who joins the team and project on confirming', async () => {
    const { team, deputy, project } = await setup()
    const admin = await createAdmin()
    expect(
      await clientAs(deputy).teams.invite({
        teamId: team.id,
        projectId: project.id,
        emails: 'New.Person@example.com',
      }),
    ).toEqual({ message: 'Invited 1 address' })

    const invite = await inviteTo('new.person@example.com')
    expect(invite.subject).toBe(subjects.invite('Dee Deputy', 'Comms'))
    expect(invite.html).toContain('Summit press')
    expect(linkParam(invite, 'email')).toBe('new.person@example.com')
    // Global admins hear of the batch.
    expect(
      await prisma.notification.findFirst({
        where: { volunteerId: admin.id, type: 'team_invites_sent' },
      }),
    ).toMatchObject({ title: '1 person invited to Comms', body: 'new.person@example.com' })
    expect((await clientAs(deputy).teams.listInvites({ teamId: team.id })).invites).toEqual([
      expect.objectContaining({
        email: 'new.person@example.com',
        project: { id: project.id, title: 'Summit press' },
        invitedBy: { id: deputy.id, name: 'Dee Deputy' },
      }),
    ])

    const signedUp = await anon().auth.signup(signupInput('new.person@example.com'))
    expect(signedUp.pending).toBe(true)
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id: signedUp.id } })
    // Confirmed from the session that signed up: nothing to reset.
    expect(
      await clientAs(person).auth.verifyEmail({
        token: await tokenFor('new.person@example.com'),
      }),
    ).toEqual({ success: true, requiresPasswordReset: false, landing: `/projects/${project.id}` })

    const savedInvite = await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: person.id } })).toMatchObject({
      approvalStatus: 'approved',
      approvedViaInviteId: savedInvite.id,
    })
    expect(savedInvite).toMatchObject({ status: 'accepted', acceptedById: person.id })
    expect(await membership(team.id, person.id)).toMatchObject({ role: 'member' })
    expect(await interest(project.id, person.id)).toMatchObject({
      status: 'accepted',
      origin: 'added',
      invitedById: deputy.id,
    })
    expect(
      await prisma.chapterAuditEvent.findFirst({
        where: { action: 'APPLICATION_APPROVED', targetVolunteerId: person.id },
      }),
    ).toMatchObject({ actorId: deputy.id })
    // The application left the staff's inbox; the inviter hears they joined.
    expect(
      await prisma.notification.count({
        where: { type: 'new_volunteer_signup', entityId: person.id },
      }),
    ).toBe(0)
    expect(
      await prisma.notification.findFirst({
        where: { volunteerId: deputy.id, type: 'team_invite_accepted' },
      }),
    ).toMatchObject({ title: 'Invited Person joined Comms from your invite' })
    expect((await clientAs(deputy).teams.listInvites({ teamId: team.id })).invites).toEqual([])
    // A global admin sees which invite approved them.
    expect(
      (await clientAs(admin).admin.volunteers.getById({ id: person.id })).approvedViaInvite,
    ).toMatchObject({ team: { id: team.id, name: 'Comms' }, invitedBy: { id: deputy.id } })
  })

  it('clears the password when the link is opened away from the session that signed up', async () => {
    const { team, leader } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'away@example.com' })
    const { id } = await anon().auth.signup(signupInput('away@example.com'))
    expect(
      await anon().auth.verifyEmail({
        token: await tokenFor('away@example.com'),
      }),
    ).toEqual({ success: true, requiresPasswordReset: true, landing: `/teams/${team.id}` })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id } })).toMatchObject({
      passwordHash: null,
      approvalStatus: 'approved',
    })
  })

  it('asks someone already on Action Hub, in any chapter, who joins by accepting', async () => {
    const { team, leader, project } = await setup()
    const known = await createMember(await createChapter(), {
      name: 'Kim Known',
      email: 'known@example.com',
    })
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: 'KNOWN@example.com',
    })
    // Asked, not added: they wait in the list like anyone else invited.
    expect(await membership(team.id, known.id)).toBeNull()
    await vi.waitFor(() =>
      expect(emails.lastTo('known@example.com').subject).toBe(
        subjects.invited('Lee Leader', 'Comms'),
      ),
    )
    expect((await clientAs(leader).teams.listInvites({ teamId: team.id })).invites).toHaveLength(1)

    const c = clientAs(known)
    const page = await c.teams.getById({ id: team.id })
    expect(page.viewerInvite).toMatchObject({
      invitedBy: { id: leader.id, name: 'Lee Leader' },
      project: { id: project.id, title: 'Summit press' },
    })
    expect(await c.teams.acceptInvite({ id: page.viewerInvite!.id })).toEqual({
      message: "You've joined the team",
      landing: `/projects/${project.id}`,
    })
    expect(await membership(team.id, known.id)).toBeTruthy()
    expect(await interest(project.id, known.id)).toMatchObject({ status: 'accepted' })
    expect(
      await prisma.notification.count({ where: { volunteerId: known.id, type: 'team_invite' } }),
    ).toBe(0)
    expect(
      await prisma.notification.findFirst({
        where: { volunteerId: leader.id, type: 'team_invite_accepted' },
      }),
    ).toMatchObject({ title: 'Kim Known joined Comms from your invite' })
    expect((await clientAs(leader).teams.listInvites({ teamId: team.id })).invites).toEqual([])
    // Approved before, so the invite approved nothing.
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: known.id } })).approvedViaInviteId,
    ).toBeNull()
    await expect(c.teams.acceptInvite({ id: page.viewerInvite!.id })).rejects.toMatchObject({
      message: 'This invite can no longer be accepted',
    })
  })

  it('lets the invited person decline, and no one else answer', async () => {
    const { team, leader } = await setup()
    const known = await createVolunteer({ email: 'decliner@example.com' })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'decliner@example.com' })
    const invite = await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })
    for (const stranger of [await createVolunteer(), leader]) {
      await expect(clientAs(stranger).teams.acceptInvite({ id: invite.id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
    }
    await expect(clientAs(known).teams.acceptInvite({ id: 999_999 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(await clientAs(known).teams.declineInvite({ id: invite.id })).toEqual({
      message: 'Invite declined',
    })
    expect(await prisma.teamInvite.findUniqueOrThrow({ where: { id: invite.id } })).toMatchObject({
      status: 'declined',
    })
    // Declined, the team no longer shows to them: it is in another chapter.
    await expect(clientAs(known).teams.getById({ id: team.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(clientAs(known).teams.acceptInvite({ id: invite.id })).rejects.toMatchObject({
      message: 'This invite can no longer be accepted',
    })
  })

  it('approves no one who applied before the invite: they join once a reviewer approves them', async () => {
    const { team, leader } = await setup()
    const applicant = await createVolunteer({
      email: 'applicant@example.com',
      approvalStatus: 'needs_info',
    })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'applicant@example.com' })
    const invite = await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })
    // Confirming or signing in again changes nothing for them.
    expect(await promoteIfEntitled(applicant)).toEqual({
      admin: false,
      promoted: false,
      landing: null,
    })
    await expect(acceptTeamInvite(applicant, invite.id)).rejects.toMatchObject({
      message: 'You can join once your application is approved',
    })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: applicant.id } })).approvalStatus,
    ).toBe('needs_info')
    await prisma.volunteer.update({
      where: { id: applicant.id },
      data: { approvalStatus: 'approved' },
    })
    expect(await acceptTeamInvite(applicant, invite.id)).toBe(`/teams/${team.id}`)
    expect(await membership(team.id, applicant.id)).toBeTruthy()
  })

  it('never has someone confirm an account they did not make: it asks them to sign in', async () => {
    const { team, leader } = await setup()
    // Set up by someone, approved by a reviewer, never confirmed.
    const unconfirmed = await createVolunteer({
      email: 'victim@example.com',
      emailConfirmed: false,
    })
    await createSession(unconfirmed.id)
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'victim@example.com' })
    const sent = await inviteTo('victim@example.com')
    expect(sent.subject).toBe(subjects.invite('Lee Leader', 'Comms'))
    expect(sent.html).toContain('Sign in')
    expect(() => linkParam(sent, 'token')).toThrow()
    // If the address is later confirmed from anywhere but the account's own session, the account's
    // password and sessions go, as an invite now waits on it.
    const token = (
      await prisma.emailVerificationToken.create({
        data: {
          volunteerId: unconfirmed.id,
          token: 'victim-confirm',
          expiresAt: new Date(Date.now() + 60_000),
        },
      })
    ).token
    expect(await anon().auth.verifyEmail({ token })).toEqual({
      success: true,
      requiresPasswordReset: true,
    })
    expect(
      await prisma.volunteer.findUniqueOrThrow({ where: { id: unconfirmed.id } }),
    ).toMatchObject({
      passwordHash: null,
    })
    expect(await prisma.session.count({ where: { volunteerId: unconfirmed.id } })).toBe(0)
    // And confirming did not put the account on the team.
    expect(await membership(team.id, unconfirmed.id)).toBeNull()
  })

  it('puts someone on the project unless its owner turned them down or took them off', async () => {
    const { team, leader, project } = await setup()
    const people = {} as Record<
      string,
      { v: Awaited<ReturnType<typeof createVolunteer>>; interestId: number }
    >
    for (const status of ['withdrawn', 'pending', 'invited', 'declined', 'removed'] as const) {
      const v = await createVolunteer({ email: `${status}@example.com` })
      const row = await prisma.workItemInterest.create({
        data: {
          volunteerId: v.id,
          workItemId: project.id,
          interestType: 'want_to_contribute',
          status,
        },
      })
      await prisma.notification.create({
        data: {
          volunteerId: leader.id,
          type: status === 'invited' ? 'project_invite' : 'new_interest',
          title: 'waiting',
          entityId: row.id,
        },
      })
      people[status] = { v, interestId: row.id }
    }
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: Object.keys(people)
        .map((s) => `${s}@example.com`)
        .join(' '),
    })
    for (const [status, { v, interestId }] of Object.entries(people)) {
      const { viewerInvite } = await clientAs(v).teams.getById({ id: team.id })
      await clientAs(v).teams.acceptInvite({ id: viewerInvite!.id })
      const kept = status === 'declined' || status === 'removed'
      expect(await interest(project.id, v.id)).toMatchObject({ status: kept ? status : 'accepted' })
      // An invite or application waiting on someone is answered.
      expect(
        await prisma.notification.count({
          where: { entityId: interestId, type: { in: ['project_invite', 'new_interest'] } },
        }),
      ).toBe(kept ? 1 : 0)
      expect(await membership(team.id, v.id)).toBeTruthy()
    }
  })

  it("tells the team's chapter staff and global admins, adding to an unread notice", async () => {
    const { team, leader, chapter } = await setup()
    const staff = await createChapterDeputy(chapter)
    const admin = await createAdmin()
    const c = clientAs(leader)
    await c.teams.invite({ teamId: team.id, emails: 'a@example.com b@example.com' })
    await c.teams.invite({ teamId: team.id, emails: 'b@example.com c@example.com' })
    const notices = (who: number) =>
      prisma.notification.findMany({
        where: { volunteerId: who, type: 'team_invites_sent' },
        select: { title: true, body: true, link: true },
        orderBy: { id: 'asc' },
      })
    for (const who of [staff, admin]) {
      expect(await notices(who.id)).toEqual([
        {
          title: '3 people invited to Comms',
          body: 'a@example.com, b@example.com, c@example.com',
          link: `/admin/teams/${team.id}`,
        },
      ])
    }
    // Once read, the next batch is a notice of its own.
    await prisma.notification.updateMany({
      where: { volunteerId: admin.id },
      data: { readAt: new Date() },
    })
    await c.teams.invite({ teamId: team.id, emails: 'd@example.com' })
    expect((await notices(admin.id)).map((n) => n.title)).toEqual([
      '3 people invited to Comms',
      '1 person invited to Comms',
    ])
  })

  it('emails an address at most once a day, whichever team invites it', async () => {
    const { team, leader } = await setup()
    const other = await createTeam({ name: 'Other' })
    const otherLeader = await createVolunteer({ name: 'Ola Other' })
    await prisma.teamMembership.create({
      data: { teamId: other.id, volunteerId: otherLeader.id, role: 'leader' },
    })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'once@example.com' })
    await clientAs(otherLeader).teams.invite({ teamId: other.id, emails: 'once@example.com' })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'once@example.com' })
    await vi.waitFor(() => expect(emails.to('once@example.com')).toHaveLength(1))
    // Both invites stand: whoever signs up joins both teams.
    expect(await prisma.teamInvite.count({ where: { email: 'once@example.com' } })).toBe(2)
    await prisma.teamInvite.updateMany({
      where: { email: 'once@example.com' },
      data: { emailedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    await clientAs(otherLeader).teams.invite({ teamId: other.id, emails: 'once@example.com' })
    await vi.waitFor(() => expect(emails.to('once@example.com')).toHaveLength(2))
    expect(emails.lastTo('once@example.com').subject).toBe(subjects.invite('Ola Other', 'Other'))
  })

  it('makes one invite of two sent to an address at once', async () => {
    const { team, leader, deputy } = await setup()
    await Promise.all(
      [leader, deputy].map((v) =>
        clientAs(v).teams.invite({ teamId: team.id, emails: 'both@example.com' }),
      ),
    )
    expect(await prisma.teamInvite.count({ where: { email: 'both@example.com' } })).toBe(1)
  })

  it('passes over, without saying so, anyone an invite must not let in', async () => {
    const { team, leader } = await setup()
    const rejected = await createVolunteer({
      email: 'rejected@example.com',
      approvalStatus: 'rejected',
    })
    const suspended = await createVolunteer({
      email: 'suspended@example.com',
      suspendedAt: new Date(),
    })
    const closed = await createVolunteer({ email: 'closed@example.com', deletedAt: new Date() })
    const original = await createVolunteer()
    const duplicate = await createVolunteer({
      email: 'duplicate@example.com',
      duplicateOfId: original.id,
    })
    await prisma.anonymisedEmail.create({ data: { emailHash: hashEmail('turned@example.com') } })
    const all =
      'rejected@example.com suspended@example.com closed@example.com duplicate@example.com turned@example.com'
    expect(await clientAs(leader).teams.invite({ teamId: team.id, emails: all })).toEqual({
      message: 'Invited 5 addresses',
    })
    expect(emails.sent).toEqual([])
    expect(
      await prisma.notification.count({
        where: {
          type: 'team_invite',
          volunteerId: { in: [rejected.id, suspended.id, closed.id, duplicate.id] },
        },
      }),
    ).toBe(0)
    // Listed as waiting, as any unknown address would be, so the list gives nothing away.
    expect((await clientAs(leader).teams.listInvites({ teamId: team.id })).invites).toHaveLength(5)
    // Even once confirmed, a rejected account is not let in.
    expect(await promoteIfEntitled(rejected)).toEqual({
      admin: false,
      promoted: false,
      landing: null,
    })
    for (const v of [rejected, suspended, closed, duplicate]) {
      expect(await membership(team.id, v.id)).toBeNull()
    }
    const invite = await prisma.teamInvite.findFirstOrThrow({
      where: { email: 'rejected@example.com' },
    })
    expect(await acceptTeamInvite(rejected, invite.id).catch((e: Error) => e.message)).toBe(
      'This invite can no longer be accepted',
    )
  })

  it('accepts nothing once an invite has expired or been withdrawn', async () => {
    const { team, leader } = await setup()
    const c = clientAs(leader)
    await c.teams.invite({ teamId: team.id, emails: 'late@example.com gone@example.com' })
    await prisma.teamInvite.updateMany({
      where: { email: 'late@example.com' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const { invites } = await c.teams.listInvites({ teamId: team.id })
    expect(invites.map((i) => i.email)).toEqual(['gone@example.com'])
    expect(await c.teams.withdrawInvite({ id: invites[0].id })).toEqual({
      message: 'Invite to gone@example.com withdrawn',
    })
    await expect(c.teams.withdrawInvite({ id: invites[0].id })).rejects.toMatchObject({
      message: 'That invite was already used',
    })
    await expect(c.teams.withdrawInvite({ id: 999_999 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    for (const email of ['late@example.com', 'gone@example.com']) {
      const { id } = await anon().auth.signup(signupInput(email))
      const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
      expect(
        await clientAs(person).auth.verifyEmail({
          token: await tokenFor(email),
        }),
      ).toEqual({ success: true, requiresPasswordReset: false })
      expect(await membership(team.id, id)).toBeNull()
    }
  })

  it('joins only the team when the project has closed since the invite', async () => {
    const { team, leader, project } = await setup()
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: 'closing@example.com',
    })
    await prisma.workItem.update({ where: { id: project.id }, data: { status: 'completed' } })
    const { id } = await anon().auth.signup(signupInput('closing@example.com'))
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    expect(
      await clientAs(person).auth.verifyEmail({
        token: await tokenFor('closing@example.com'),
      }),
    ).toMatchObject({ landing: `/teams/${team.id}` })
    expect(await membership(team.id, id)).toBeTruthy()
    expect(await interest(project.id, id)).toBeNull()
  })

  it('renews a pending invite to the same address rather than adding another', async () => {
    const { team, leader, deputy, project } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'again@example.com' })
    await clientAs(deputy).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: 'again@example.com',
    })
    expect(await prisma.teamInvite.findMany({ where: { email: 'again@example.com' } })).toEqual([
      expect.objectContaining({ projectId: project.id, invitedById: deputy.id }),
    ])
  })

  it('refuses whoever does not run the team, bad input and too many invites', async () => {
    const { team, leader, member, chapter } = await setup()
    const other = await createProject({ title: 'Not theirs' })
    const c = clientAs(leader)
    const elsewhereStaff = clientAs(await createChapterDeputy(await createChapter()))
    const otherTeam = await createTeam({ nationalChapterId: chapter.id })
    const otherLeader = await createMember(chapter)
    await prisma.teamMembership.create({
      data: { teamId: otherTeam.id, volunteerId: otherLeader.id, role: 'leader' },
    })
    for (const outsider of [clientAs(member), elsewhereStaff, clientAs(otherLeader)]) {
      await expect(
        outsider.teams.invite({ teamId: team.id, emails: 'a@example.com' }),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      await expect(outsider.teams.listInvites({ teamId: team.id })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    }
    await c.teams.invite({ teamId: team.id, emails: 'w@example.com' })
    const invite = await prisma.teamInvite.findFirstOrThrow({ where: { email: 'w@example.com' } })
    for (const outsider of [clientAs(member), elsewhereStaff, clientAs(otherLeader)]) {
      await expect(outsider.teams.withdrawInvite({ id: invite.id })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    }
    await expect(
      c.teams.invite({ teamId: 999_999, emails: 'a@example.com' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(c.teams.invite({ teamId: team.id, emails: 'a@ b@x' })).rejects.toMatchObject({
      message: 'Not email addresses: a@, b@x',
    })
    await expect(c.teams.invite({ teamId: team.id, emails: ' ' })).rejects.toMatchObject({
      message: 'Paste at least one email address',
    })
    const many = Array.from({ length: 51 }, (_, i) => `p${i}@example.com`).join(' ')
    await expect(c.teams.invite({ teamId: team.id, emails: many })).rejects.toMatchObject({
      message: 'Invite at most 50 addresses at a time',
    })
    await expect(
      c.teams.invite({ teamId: team.id, projectId: other.id, emails: 'a@example.com' }),
    ).rejects.toMatchObject({ message: "Choose one of the team's open projects" })
    rateLimit.denyNext()
    await expect(
      c.teams.invite({ teamId: team.id, emails: 'a@example.com' }),
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
    expect(rateLimit.configFor(`team-invite:${leader.id}`)).toEqual({
      limit: 10,
      windowMs: 60 * 60 * 1000,
    })
  })

  it('lets a leader who lives in another chapter invite to their team', async () => {
    const { team } = await setup()
    const abroad = await createMember(await createChapter(), { name: 'Abe Abroad' })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: abroad.id, role: 'deputy' },
    })
    await clientAs(abroad).teams.invite({ teamId: team.id, emails: 'via-abroad@example.com' })
    const { id } = await anon().auth.signup(signupInput('via-abroad@example.com'))
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    await clientAs(person).auth.verifyEmail({
      token: await tokenFor('via-abroad@example.com'),
    })
    expect(await membership(team.id, id)).toBeTruthy()
  })

  it('tries an address again on the next invite when its email could not be sent', async () => {
    const { team, leader } = await setup()
    emails.failNext()
    // The reply is the same whatever became of each address.
    expect(
      await clientAs(leader).teams.invite({ teamId: team.id, emails: 'fails@example.com' }),
    ).toEqual({ message: 'Invited 1 address' })
    await vi.waitFor(async () =>
      expect(
        (await prisma.teamInvite.findFirstOrThrow({ where: { email: 'fails@example.com' } }))
          .emailedAt,
      ).toBeNull(),
    )
    expect(emails.to('fails@example.com')).toHaveLength(0)
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'fails@example.com' })
    await vi.waitFor(() => expect(emails.to('fails@example.com')).toHaveLength(1))
  })
})

describe('an inviter who can no longer invite', () => {
  const address = (teamId: number) => `stale${teamId}@example.com`
  async function invited() {
    const s = await setup()
    await clientAs(s.deputy).teams.invite({ teamId: s.team.id, emails: address(s.team.id) })
    return s
  }
  const status = async (teamId: number) =>
    (await prisma.teamInvite.findFirstOrThrow({ where: { teamId } })).status
  async function signUpAndConfirm(teamId: number) {
    const { id } = await anon().auth.signup(signupInput(address(teamId)))
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    await clientAs(person).auth.verifyEmail({
      token: linkParam(emails.lastTo(address(teamId)), 'token'),
    })
    return prisma.volunteer.findUniqueOrThrow({ where: { id } })
  }

  it('withdraws their invites when they stop being deputy, leave or are removed', async () => {
    const { team, leader, deputy } = await invited()
    await clientAs(leader).teams.setMemberRole({
      teamId: team.id,
      volunteerId: deputy.id,
      role: 'member',
    })
    expect(await status(team.id)).toBe('withdrawn')
    const person = await signUpAndConfirm(team.id)
    expect(person.approvalStatus).toBe('pending')
    expect(await membership(team.id, person.id)).toBeNull()
  })

  it('withdraws their invites when they leave the team or are taken off it', async () => {
    const { team, leader, deputy } = await invited()
    await clientAs(deputy).teams.leave({ id: team.id })
    expect(await status(team.id)).toBe('withdrawn')
    await prisma.teamInvite.updateMany({ where: { teamId: team.id }, data: { status: 'pending' } })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: deputy.id, role: 'deputy' },
    })
    await clientAs(leader).teams.removeMember({ teamId: team.id, volunteerId: deputy.id })
    expect(await status(team.id)).toBe('withdrawn')
  })

  it("withdraws a leader's invites when another is made leader", async () => {
    const { team, leader, member } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: address(team.id) })
    await clientAs(await createAdmin()).admin.teams.setLeader({
      teamId: team.id,
      volunteerId: member.id,
    })
    expect(await status(team.id)).toBe('withdrawn')
  })

  it('withdraws their invites when they are suspended or close their account', async () => {
    const { team, deputy } = await invited()
    await clientAs(await createAdmin()).admin.volunteers.setSuspended({
      volunteerId: deputy.id,
      suspended: true,
      reason: 'testing',
    })
    expect(await status(team.id)).toBe('withdrawn')
    const s = await setup()
    await clientAs(s.leader).teams.invite({ teamId: s.team.id, emails: 'closer@example.com' })
    await clientAs(s.leader).auth.deleteAccount({ password: TEST_PASSWORD })
    expect(
      (await prisma.teamInvite.findFirstOrThrow({ where: { email: 'closer@example.com' } })).status,
    ).toBe('withdrawn')
  })

  it('accepts nothing for an inviter who lost the role some other way', async () => {
    const { team, deputy } = await invited()
    // Off the team without the usual path, so their invite is still pending.
    await prisma.teamMembership.deleteMany({ where: { teamId: team.id, volunteerId: deputy.id } })
    expect(await status(team.id)).toBe('pending')
    const person = await signUpAndConfirm(team.id)
    expect(person.approvalStatus).toBe('pending')
    expect(await membership(team.id, person.id)).toBeNull()
    expect(await status(team.id)).toBe('withdrawn')
  })

  it('accepts nothing for an inviter suspended some other way', async () => {
    const { team, deputy } = await invited()
    await prisma.volunteer.update({ where: { id: deputy.id }, data: { suspendedAt: new Date() } })
    const person = await signUpAndConfirm(team.id)
    expect(await membership(team.id, person.id)).toBeNull()
  })
})

describe('team invite edges', () => {
  it('refuses a batch over the limit however it is called', async () => {
    const { team, leader } = await setup()
    const emails = Array.from({ length: 51 }, (_, i) => `q${i}@example.com`)
    await expect(inviteToTeam({ team, project: null, emails, inviter: leader })).rejects.toThrow(
      'Too many addresses',
    )
  })

  it('accepts an invite once when the address is confirmed twice at once', async () => {
    const { team, leader } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'twice@example.com' })
    const twice = await createVolunteer({ email: 'twice@example.com', approvalStatus: 'pending' })
    await Promise.all([acceptTeamInvites(twice), acceptTeamInvites(twice)])
    expect(await prisma.teamMembership.count({ where: { volunteerId: twice.id } })).toBe(1)
    expect(
      await prisma.notification.count({
        where: { volunteerId: leader.id, type: 'team_invite_accepted' },
      }),
    ).toBe(1)
  })
})

describe('settling team invites', () => {
  it('accepts no expired invite, and leaves an answered one as it was', async () => {
    const { team, leader, deputy } = await setup()
    const known = await createVolunteer({ email: 'settled@example.com' })
    await clientAs(deputy).teams.invite({ teamId: team.id, emails: 'settled@example.com' })
    const invite = await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })
    await prisma.teamInvite.update({
      where: { id: invite.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    await expect(clientAs(known).teams.acceptInvite({ id: invite.id })).rejects.toMatchObject({
      message: 'This invite can no longer be accepted',
    })
    expect(await membership(team.id, known.id)).toBeNull()
    await prisma.teamInvite.update({
      where: { id: invite.id },
      data: { expiresAt: new Date(Date.now() + 60_000) },
    })
    await clientAs(known).teams.acceptInvite({ id: invite.id })
    // The deputy steps down; asking again changes nothing about the accepted invite.
    await clientAs(leader).teams.setMemberRole({
      teamId: team.id,
      volunteerId: deputy.id,
      role: 'member',
    })
    await expect(clientAs(known).teams.acceptInvite({ id: invite.id })).rejects.toMatchObject({
      message: 'This invite can no longer be accepted',
    })
    expect(await prisma.teamInvite.findUniqueOrThrow({ where: { id: invite.id } })).toMatchObject({
      status: 'accepted',
      acceptedById: known.id,
    })
  })

  it('leaves to a reviewer someone whose application they took up before confirming', async () => {
    const { team, leader } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'reviewed@example.com' })
    const { id } = await anon().auth.signup(signupInput('reviewed@example.com'))
    await prisma.volunteer.update({ where: { id }, data: { approvalStatus: 'needs_info' } })
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    await clientAs(person).auth.verifyEmail({
      token: await tokenFor('reviewed@example.com'),
    })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id } })).toMatchObject({
      approvalStatus: 'needs_info',
      approvedViaInviteId: null,
    })
    expect(await membership(team.id, id)).toBeNull()
    // Still waiting: approved by the reviewer, they join from the team's page.
    const approved = await prisma.volunteer.update({
      where: { id },
      data: { approvalStatus: 'approved' },
    })
    const { viewerInvite } = await clientAs(approved).teams.getById({ id: team.id })
    await clientAs(approved).teams.acceptInvite({ id: viewerInvite!.id })
    expect(await membership(team.id, id)).toBeTruthy()
  })

  it('never acts on the invite of someone turned down, whatever happens to them after', async () => {
    const { team, leader } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'turned-down@example.com' })
    const { id } = await anon().auth.signup(signupInput('turned-down@example.com'))
    await prisma.volunteer.update({ where: { id }, data: { approvalStatus: 'rejected' } })
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    await clientAs(person).auth.verifyEmail({ token: await tokenFor('turned-down@example.com') })
    // Still listed as invited, as any other address is.
    expect((await clientAs(leader).teams.listInvites({ teamId: team.id })).invites).toHaveLength(1)
    expect(await membership(team.id, id)).toBeNull()
    // Reopened later, a sign-in does not approve them: a reviewer has their application.
    await prisma.volunteer.update({ where: { id }, data: { approvalStatus: 'needs_info' } })
    expect(
      await promoteIfEntitled(await prisma.volunteer.findUniqueOrThrow({ where: { id } })),
    ).toMatchObject({ promoted: false })
    expect((await prisma.volunteer.findUniqueOrThrow({ where: { id } })).approvalStatus).toBe(
      'needs_info',
    )
    expect(await membership(team.id, id)).toBeNull()
  })

  it('asks a confirmed account once per invite, and clears the ask when it is withdrawn', async () => {
    const { team, leader } = await setup()
    const known = await createVolunteer({ email: 'asked-once@example.com' })
    const c = clientAs(leader)
    await c.teams.invite({ teamId: team.id, emails: 'asked-once@example.com' })
    await c.teams.invite({ teamId: team.id, emails: 'asked-once@example.com' })
    const asks = () =>
      prisma.notification.count({ where: { volunteerId: known.id, type: 'team_invite' } })
    expect(await asks()).toBe(1)
    const { invites } = await c.teams.listInvites({ teamId: team.id })
    await c.teams.withdrawInvite({ id: invites[0].id })
    expect(await asks()).toBe(0)
  })

  it('renews no expired invite: a new one dates from now', async () => {
    const { team, leader } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'lapsed@example.com' })
    await prisma.teamInvite.updateMany({
      where: { email: 'lapsed@example.com' },
      data: { expiresAt: new Date(Date.now() - 1000), createdAt: new Date(Date.now() - 2000) },
    })
    // They sign up on their own after it lapsed, then are invited again.
    const { id } = await anon().auth.signup(signupInput('lapsed@example.com'))
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'lapsed@example.com' })
    expect(await prisma.teamInvite.count({ where: { email: 'lapsed@example.com' } })).toBe(2)
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    await promoteIfEntitled({ ...person, emailConfirmed: true })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id } })).toMatchObject({
      approvalStatus: 'pending',
    })
    expect(await membership(team.id, id)).toBeNull()
  })

  it('answers their application to join when they accept an invite', async () => {
    const { team, leader } = await setup()
    const known = await createVolunteer({ email: 'applied@example.com' })
    const request = await prisma.teamJoinRequest.create({
      data: { teamId: team.id, volunteerId: known.id },
    })
    await prisma.notification.create({
      data: {
        volunteerId: leader.id,
        type: 'team_join_request',
        title: 'applied',
        entityId: request.id,
      },
    })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'applied@example.com' })
    const { viewerInvite } = await clientAs(known).teams.getById({ id: team.id })
    await clientAs(known).teams.acceptInvite({ id: viewerInvite!.id })
    expect(
      await prisma.teamJoinRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).toMatchObject({ status: 'accepted', reviewedById: leader.id })
    expect(
      await prisma.notification.count({
        where: { type: 'team_join_request', entityId: request.id },
      }),
    ).toBe(0)
  })
})

describe('team invites and unconfirmed or settled accounts', () => {
  it('shows an unconfirmed account no invite, and waits on no address it has not proved', async () => {
    const { team, leader } = await setup()
    const unproved = await createVolunteer({ email: 'unproved@example.com', emailConfirmed: false })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'unproved@example.com' })
    expect(await inviteAwaitsAddress(unproved)).toBe(false)
    await prisma.teamMembership.create({ data: { teamId: team.id, volunteerId: unproved.id } })
    expect((await clientAs(unproved).teams.getById({ id: team.id })).viewerInvite).toBeNull()
  })

  it('leaves someone already helping on the project as they are', async () => {
    const { team, leader, project } = await setup()
    const helping = await createVolunteer({ email: 'helping@example.com' })
    const row = await prisma.workItemInterest.create({
      data: {
        volunteerId: helping.id,
        workItemId: project.id,
        interestType: 'want_to_own',
        status: 'accepted',
      },
    })
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: 'helping@example.com',
    })
    const { viewerInvite } = await clientAs(helping).teams.getById({ id: team.id })
    await clientAs(helping).teams.acceptInvite({ id: viewerInvite!.id })
    expect(await interest(project.id, helping.id)).toEqual(row)
  })
})

describe('team invites to accounts that prove their address later', () => {
  it('asks an account invited before it was confirmed, once it is', async () => {
    const { team, leader } = await setup()
    const later = await createVolunteer({ email: 'later@example.com', emailConfirmed: false })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'later@example.com' })
    const asks = () =>
      prisma.notification.findMany({
        where: { volunteerId: later.id, type: 'team_invite' },
        select: { link: true },
      })
    expect(await asks()).toEqual([])
    const confirmed = await prisma.volunteer.update({
      where: { id: later.id },
      data: { emailConfirmed: true },
    })
    await promoteIfEntitled(confirmed)
    await promoteIfEntitled(confirmed)
    expect(await asks()).toEqual([{ link: `/teams/${team.id}` }])
    expect(await membership(team.id, later.id)).toBeNull()
  })

  it('clears no password for an invite whose inviter can no longer invite', async () => {
    const { team, leader, deputy } = await setup()
    const waiting = await createVolunteer({ email: 'waits@example.com', emailConfirmed: false })
    await clientAs(deputy).teams.invite({ teamId: team.id, emails: 'waits@example.com' })
    const confirmed = { ...waiting, emailConfirmed: true }
    expect(await inviteAwaitsAddress(confirmed)).toBe(true)
    // Off the team by a path that leaves the invite pending.
    await prisma.teamMembership.deleteMany({ where: { teamId: team.id, volunteerId: deputy.id } })
    expect(await inviteAwaitsAddress(confirmed)).toBe(false)
    void leader
  })

  it('keeps the invites of someone who still manages the team after stepping down', async () => {
    const { team, leader, chapter } = await setup()
    const staff = await createChapterDeputy(chapter)
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: staff.id, role: 'deputy' },
    })
    await clientAs(staff).teams.invite({ teamId: team.id, emails: 'kept@example.com' })
    await clientAs(leader).teams.setMemberRole({
      teamId: team.id,
      volunteerId: staff.id,
      role: 'member',
    })
    expect(
      (await prisma.teamInvite.findFirstOrThrow({ where: { email: 'kept@example.com' } })).status,
    ).toBe('pending')
  })

  it('sends overseers a new notice once the last one went out by email', async () => {
    const { team, leader } = await setup()
    const admin = await createAdmin()
    const c = clientAs(leader)
    await c.teams.invite({ teamId: team.id, emails: 'e1@example.com' })
    await prisma.notification.updateMany({
      where: { volunteerId: admin.id, type: 'team_invites_sent' },
      data: { emailedAt: new Date() },
    })
    await c.teams.invite({ teamId: team.id, emails: 'e2@example.com' })
    expect(
      await prisma.notification.count({
        where: { volunteerId: admin.id, type: 'team_invites_sent', entityId: team.id },
      }),
    ).toBe(2)
  })
})

describe('team invites at the edges of an account', () => {
  it('waits on no address whose account was decided against, or is unproved', async () => {
    const { team, leader } = await setup()
    const rejected = await createVolunteer({
      email: 'no-wait@example.com',
      approvalStatus: 'rejected',
    })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'no-wait@example.com' })
    expect(await inviteAwaitsAddress(rejected)).toBe(false)
    expect(await acceptTeamInvites({ ...rejected, emailConfirmed: false })).toEqual({
      approved: false,
      landing: null,
    })
  })

  it('takes an account with no creation date as older than any invite', async () => {
    const { team, leader } = await setup()
    const old = await createVolunteer({ email: 'undated@example.com', approvalStatus: 'pending' })
    await prisma.volunteer.update({ where: { id: old.id }, data: { createdAt: null } })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'undated@example.com' })
    expect(await acceptTeamInvites(old)).toEqual({ approved: false, landing: null })
    expect(await membership(team.id, old.id)).toBeNull()
    expect(
      await prisma.notification.count({ where: { volunteerId: old.id, type: 'team_invite' } }),
    ).toBe(1)
  })
})

describe('how often a team invite reaches someone', () => {
  it('asks a confirmed account at most once a day, however often it is invited', async () => {
    const { team, leader } = await setup()
    const other = await createTeam({ name: 'Other' })
    const otherLeader = await createVolunteer()
    await prisma.teamMembership.create({
      data: { teamId: other.id, volunteerId: otherLeader.id, role: 'leader' },
    })
    const known = await createVolunteer({ email: 'popular@example.com' })
    const c = clientAs(leader)
    await c.teams.invite({ teamId: team.id, emails: 'popular@example.com' })
    const asks = () =>
      prisma.notification.count({ where: { volunteerId: known.id, type: 'team_invite' } })
    await vi.waitFor(async () => expect(await asks()).toBe(1))
    await vi.waitFor(() => expect(emails.to('popular@example.com')).toHaveLength(1))
    // Withdrawn (which takes back its ask) and sent again, then sent by another team: nothing
    // more reaches them today.
    const { invites } = await c.teams.listInvites({ teamId: team.id })
    await c.teams.withdrawInvite({ id: invites[0].id })
    await c.teams.invite({ teamId: team.id, emails: 'popular@example.com' })
    await clientAs(otherLeader).teams.invite({ teamId: other.id, emails: 'popular@example.com' })
    expect(await asks()).toBe(0)
    expect(emails.to('popular@example.com')).toHaveLength(1)
    // A day on, the next invite asks again.
    await prisma.teamInvite.updateMany({
      where: { email: 'popular@example.com' },
      data: { emailedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    await clientAs(otherLeader).teams.invite({ teamId: other.id, emails: 'popular@example.com' })
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.count({
          where: { volunteerId: known.id, type: 'team_invite', link: `/teams/${other.id}` },
        }),
      ).toBe(1),
    )
  })

  it('dates an invite renewed by someone else from the renewal', async () => {
    const { team, leader, deputy } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'between@example.com' })
    // They sign up on their own, then the deputy invites them again.
    const { id } = await anon().auth.signup(signupInput('between@example.com'))
    await clientAs(deputy).teams.invite({ teamId: team.id, emails: 'between@example.com' })
    const invite = await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    expect(invite.createdAt.getTime()).toBeGreaterThan(person.createdAt!.getTime())
    await clientAs(person).auth.verifyEmail({ token: await tokenFor('between@example.com') })
    // The live invite came after their account, so it asks rather than approves.
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id } })).toMatchObject({
      approvalStatus: 'pending',
    })
    expect(await membership(team.id, id)).toBeNull()
  })

  it('keeps the date of an invite its own sender renews', async () => {
    const { team, leader } = await setup()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'same@example.com' })
    const first = await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'same@example.com' })
    expect(
      (await prisma.teamInvite.findFirstOrThrow({ where: { teamId: team.id } })).createdAt,
    ).toEqual(first.createdAt)
  })
})

describe('staff see who came in by invite', () => {
  it('shows reviewers, chapter staff and the directory how someone came in', async () => {
    const { team, leader, chapter } = await setup()
    const staff = clientAs(await createChapterDeputy(chapter))
    // One applies after being invited; one is approved by an invite.
    const applicant = await createMember(chapter, {
      email: 'waiting-applicant@example.com',
      approvalStatus: 'pending',
    })
    await clientAs(leader).teams.invite({
      teamId: team.id,
      emails: 'waiting-applicant@example.com new-by-invite@example.com',
    })
    const { id } = await anon().auth.signup({
      ...signupInput('new-by-invite@example.com'),
      country: chapter.country,
    })
    const person = await prisma.volunteer.findUniqueOrThrow({ where: { id } })
    await clientAs(person).auth.verifyEmail({ token: await tokenFor('new-by-invite@example.com') })
    const origin = {
      team: { id: team.id, name: 'Comms' },
      invitedBy: { id: leader.id, name: 'Lee Leader' },
    }

    const queue = await staff.admin.applications.list({ filter: 'mine' })
    expect(queue.find((a) => a.id === applicant.id)).toMatchObject({
      waitingInvite: origin,
      approvedViaInvite: null,
    })
    expect((await staff.admin.applications.getById({ id: applicant.id })).waitingInvite).toEqual(
      origin,
    )
    const invited = await staff.admin.applications.list({ filter: 'invited' })
    expect(invited.map((a) => a.id)).toEqual([id])
    expect(invited[0].approvedViaInvite).toEqual(origin)

    const members = (await staff.admin.chapters.get({ chapterId: chapter.id })).members
    expect(members.find((m) => m.id === id)?.approvedViaInvite).toEqual(origin)

    const directory = async (c: ReturnType<typeof clientAs>) =>
      (await c.volunteers.list({ chapter: chapter.id })).volunteers.find((v) => v.id === id)
    expect((await directory(staff))?.approvedViaInvite).toEqual(origin)
    // A plain member of the chapter does not see it.
    expect((await directory(clientAs(await createMember(chapter))))?.approvedViaInvite).toBeNull()
  })
})
