import { describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { hashEmail, promoteIfEntitled } from '@/lib/auth'
import { acceptTeamInvites, inviteToTeam, parseInviteEmails } from '@/lib/team-invites'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createMember,
  createProject,
  createTeam,
  createVolunteer,
} from '@/test/factories'
import { anon, clientAs } from '@/test/rpc'
import { emails, linkParam } from '@/test/fakes/email'
import { rateLimit } from '@/test/fakes/rate-limit'

const subjects = {
  invite: (by: string, team: string) => `${by} invited you to join ${team} on Action Hub`,
  added: (team: string) => `You've been added to ${team}`,
  approved: 'Your Action Hub application has been approved',
}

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

    const invite = emails.lastTo('new.person@example.com')
    expect(invite.subject).toBe(subjects.invite('Dee Deputy', 'Comms'))
    expect(invite.html).toContain('Summit press')
    expect(linkParam(invite, 'email')).toBe('new.person@example.com')
    // Global admins hear of the batch.
    expect(
      await prisma.notification.findFirst({
        where: { volunteerId: admin.id, type: 'team_invites_sent' },
      }),
    ).toMatchObject({ title: 'Dee Deputy invited 1 person to Comms' })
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
        token: linkParam(emails.lastTo('new.person@example.com'), 'token'),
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
        token: linkParam(emails.lastTo('away@example.com'), 'token'),
      }),
    ).toEqual({ success: true, requiresPasswordReset: true, landing: `/teams/${team.id}` })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id } })).toMatchObject({
      passwordHash: null,
      approvalStatus: 'approved',
    })
  })

  it('adds someone already on Action Hub at once, and tells them', async () => {
    const { team, leader, project } = await setup()
    const known = await createVolunteer({ email: 'known@example.com' })
    const applicant = await createVolunteer({
      email: 'applicant@example.com',
      approvalStatus: 'pending',
    })
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: 'KNOWN@example.com, applicant@example.com',
    })
    // No invite to sign up: they are told they were added, by their notification settings.
    await vi.waitFor(() =>
      expect(emails.lastTo('known@example.com').subject).toBe(subjects.added('Comms')),
    )
    expect(await membership(team.id, known.id)).toBeTruthy()
    expect(await interest(project.id, known.id)).toMatchObject({ status: 'accepted' })
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.findFirst({
          where: { volunteerId: known.id, type: 'team_invite_added' },
        }),
      ).toMatchObject({ title: "You've been added to Comms", link: `/projects/${project.id}` }),
    )
    // Already approved, so the invite approved nothing.
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: known.id } })).approvedViaInviteId,
    ).toBeNull()
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: applicant.id } })).toMatchObject(
      { approvalStatus: 'approved', approvedViaInviteId: expect.any(Number) },
    )
    // Approved from the team page, they hear so as from a reviewer.
    await vi.waitFor(() =>
      expect(emails.to('applicant@example.com').map((e) => e.subject)).toContain(subjects.approved),
    )
    expect(
      await prisma.notification.count({
        where: { volunteerId: applicant.id, type: 'application_approved' },
      }),
    ).toBe(1)

    // Already on the project and team: a second invite changes nothing.
    const before = await interest(project.id, known.id)
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: 'known@example.com',
    })
    expect(await interest(project.id, known.id)).toEqual(before)
    // Nothing changed, so nobody is told again.
    expect(
      await prisma.notification.count({
        where: { volunteerId: known.id, type: 'team_invite_added' },
      }),
    ).toBe(1)
    expect(
      await prisma.notification.count({
        where: { volunteerId: leader.id, type: 'team_invite_accepted' },
      }),
    ).toBe(2)
  })

  it('puts someone on the project unless its owner turned them down or took them off', async () => {
    const { team, leader, project } = await setup()
    const people = {} as Record<string, { id: number; interestId: number }>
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
      people[status] = { id: v.id, interestId: row.id }
    }
    await clientAs(leader).teams.invite({
      teamId: team.id,
      projectId: project.id,
      emails: Object.keys(people)
        .map((s) => `${s}@example.com`)
        .join(' '),
    })
    for (const [status, { id, interestId }] of Object.entries(people)) {
      const kept = status === 'declined' || status === 'removed'
      expect(await interest(project.id, id)).toMatchObject({ status: kept ? status : 'accepted' })
      // An invite or application waiting on someone is answered.
      expect(await prisma.notification.count({ where: { entityId: interestId } })).toBe(
        kept ? 1 : 0,
      )
      expect(await membership(team.id, id)).toBeTruthy()
    }
  })

  it("tells the team's chapter staff and the global admins of each batch, once each", async () => {
    const { team, leader, chapter } = await setup()
    const staff = await createChapterDeputy(chapter)
    const admin = await createAdmin()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'a@example.com b@example.com' })
    for (const who of [staff, admin]) {
      expect(
        await prisma.notification.findMany({
          where: { volunteerId: who.id, type: 'team_invites_sent' },
          select: { title: true, body: true, link: true },
        }),
      ).toEqual([
        {
          title: 'Lee Leader invited 2 people to Comms',
          body: 'a@example.com, b@example.com',
          link: `/admin/teams/${team.id}`,
        },
      ])
    }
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
    for (const v of [rejected, suspended, closed, duplicate]) {
      expect(await membership(team.id, v.id)).toBeNull()
    }
    // Listed as waiting, as any unknown address would be, so the list gives nothing away.
    expect((await clientAs(leader).teams.listInvites({ teamId: team.id })).invites).toHaveLength(5)
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: rejected.id } })).approvalStatus,
    ).toBe('rejected')
  })

  it('sends an unconfirmed account a link to confirm, and never lets in one turned down since', async () => {
    const { team, leader } = await setup()
    const [waiting, refused] = [
      await createVolunteer({
        email: 'waiting@example.com',
        emailConfirmed: false,
        approvalStatus: 'pending',
      }),
      await createVolunteer({ email: 'refused@example.com', emailConfirmed: false }),
    ]
    await clientAs(leader).teams.invite({
      teamId: team.id,
      emails: 'waiting@example.com refused@example.com',
    })
    const sent = emails.lastTo('waiting@example.com')
    expect(sent.subject).toBe(subjects.invite('Lee Leader', 'Comms'))
    expect(sent.html).toContain('Confirm your address')
    expect(await membership(team.id, waiting.id)).toBeNull()
    expect(await clientAs(waiting).auth.verifyEmail({ token: linkParam(sent, 'token') })).toEqual({
      success: true,
      requiresPasswordReset: false,
      landing: `/teams/${team.id}`,
    })
    expect(await membership(team.id, waiting.id)).toBeTruthy()
    // Rejected before they confirmed: the invite does not override it.
    await prisma.volunteer.update({
      where: { id: refused.id },
      data: { approvalStatus: 'rejected' },
    })
    expect(await promoteIfEntitled({ ...refused, emailConfirmed: true })).toEqual({
      admin: false,
      promoted: false,
      landing: null,
    })
    expect(await membership(team.id, refused.id)).toBeNull()
  })

  it('keeps the password of an account the invite only adds, wherever the link is opened', async () => {
    const { team, leader } = await setup()
    const approved = await createVolunteer({ email: 'approved@example.com', emailConfirmed: false })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'approved@example.com' })
    expect(
      await anon().auth.verifyEmail({
        token: linkParam(emails.lastTo('approved@example.com'), 'token'),
      }),
    ).toEqual({ success: true, requiresPasswordReset: false, landing: `/teams/${team.id}` })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: approved.id } })).passwordHash,
    ).not.toBeNull()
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
          token: linkParam(emails.lastTo(email), 'token'),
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
        token: linkParam(emails.lastTo('closing@example.com'), 'token'),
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

  it('refuses members who do not run the team, bad input and too many invites', async () => {
    const { team, leader, member } = await setup()
    const other = await createProject({ title: 'Not theirs' })
    const c = clientAs(leader)
    await expect(
      clientAs(member).teams.invite({ teamId: team.id, emails: 'a@example.com' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(clientAs(member).teams.listInvites({ teamId: team.id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(
      c.teams.invite({ teamId: 999_999, emails: 'a@example.com' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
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
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
    expect(rateLimit.configFor(`team-invite:${leader.id}`)).toEqual({
      limit: 10,
      windowMs: 60 * 60 * 1000,
    })
    expect(emails.sent).toEqual([])
  })

  it('says how many invites could not be emailed', async () => {
    const { team, leader } = await setup()
    emails.failNext()
    expect(
      await clientAs(leader).teams.invite({
        teamId: team.id,
        emails: 'fails@example.com works@example.com',
      }),
    ).toEqual({ message: 'Invited 2 addresses; 1 could not be emailed, try them again later' })
    expect(emails.to('works@example.com')).toHaveLength(1)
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
    const twice = await createVolunteer({ email: 'twice@example.com', emailConfirmed: false })
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'twice@example.com' })
    const confirmed = { ...twice, emailConfirmed: true }
    await Promise.all([acceptTeamInvites(confirmed), acceptTeamInvites(confirmed)])
    expect(await prisma.teamMembership.count({ where: { volunteerId: twice.id } })).toBe(1)
    expect(
      await prisma.notification.count({
        where: { volunteerId: leader.id, type: 'team_invite_accepted' },
      }),
    ).toBe(1)
  })

  it('still approves when the approval email cannot be sent', async () => {
    const { team, leader } = await setup()
    const applicant = await createVolunteer({
      email: 'unlucky@example.com',
      approvalStatus: 'pending',
    })
    emails.failAll()
    await clientAs(leader).teams.invite({ teamId: team.id, emails: 'unlucky@example.com' })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: applicant.id } })).approvalStatus,
    ).toBe('approved')
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.count({
          where: { volunteerId: applicant.id, type: 'application_approved' },
        }),
      ).toBe(1),
    )
  })
})
