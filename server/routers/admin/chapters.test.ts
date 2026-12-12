import { describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createMember,
  createVolunteer,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { clientAs } from '@/test/rpc'

const forbidden = { code: 'FORBIDDEN' }
const notFound = { code: 'NOT_FOUND' }
const actions = async (chapterId: number) =>
  (
    await prisma.chapterAuditEvent.findMany({
      where: { nationalChapterId: chapterId },
      orderBy: { id: 'asc' },
    })
  ).map((e) => e.action)
const moveNotices = async (volunteerId: number) =>
  (
    await prisma.notification.findMany({
      where: { volunteerId, type: 'chapter_reassigned' },
      orderBy: { id: 'asc' },
    })
  ).map((n) => n.title)

describe('admin.chapters for a global admin', () => {
  it('opens a chapter for a listed country, placing the pool members who live there', async () => {
    const admin = clientAs(await createAdmin())
    const waiting = await createVolunteer({ country: 'Ghana' })
    const elsewhere = await createVolunteer({ country: 'Kenya' })
    const suggester = await createVolunteer()
    await prisma.localGroupSuggestion.create({
      data: { name: 'Accra', country: 'Ghana', suggestedById: suggester.id },
    })

    expect(await admin.admin.chapters.create({ country: 'Ghana' })).toMatchObject({
      name: 'Ghana',
      placedFromPool: 1,
    })
    const ghana = await prisma.nationalChapter.findUniqueOrThrow({ where: { country: 'Ghana' } })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: waiting.id } })).nationalChapterId,
    ).toBe(ghana.id)
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: elsewhere.id } })).nationalChapterId,
    ).toBeNull()
    expect(
      (await prisma.localGroupSuggestion.findFirstOrThrow({ where: { name: 'Accra' } }))
        .nationalChapterId,
    ).toBe(ghana.id)
    expect(await actions(ghana.id)).toEqual(['CHAPTER_CREATED'])

    await expect(admin.admin.chapters.create({ country: 'Ghana' })).rejects.toMatchObject({
      message: 'That country already has a chapter',
    })
    await expect(admin.admin.chapters.create({ country: 'Atlantis' })).rejects.toMatchObject({
      message: 'Unknown country',
    })

    const list = await admin.admin.chapters.list()
    expect(list.chapters.find((c) => c.id === ghana.id)).toMatchObject({
      memberCount: 1,
      deputyCount: 0,
      lead: null,
    })
    expect(list.availableCountries.map((c) => c.value)).not.toContain('Ghana')
    expect(list.poolCount).toBeGreaterThanOrEqual(2)
    expect((await admin.admin.chapters.pool()).map((p) => p.id)).toContain(elsewhere.id)
  })

  it('appoints and replaces a lead from among the members', async () => {
    const admin = await createAdmin()
    const c = clientAs(admin)
    const chapter = await createChapter()
    const first = await createChapterDeputy(chapter, { name: 'First' })
    const second = await createMember(chapter, { name: 'Second' })
    const outsider = await createVolunteer({ name: 'Outsider' })

    expect(
      await c.admin.chapters.appointLead({ chapterId: chapter.id, volunteerId: first.id }),
    ).toEqual({ message: 'First now leads the chapter' })
    // A deputy made lead is no longer a deputy as well.
    expect(await prisma.chapterDeputy.findUnique({ where: { volunteerId: first.id } })).toBeNull()
    await c.admin.chapters.appointLead({ chapterId: chapter.id, volunteerId: first.id })
    await c.admin.chapters.appointLead({ chapterId: chapter.id, volunteerId: second.id })
    expect(
      (await prisma.nationalChapter.findUniqueOrThrow({ where: { id: chapter.id } })).leadId,
    ).toBe(second.id)
    await expect(
      c.admin.chapters.appointLead({ chapterId: chapter.id, volunteerId: outsider.id }),
    ).rejects.toMatchObject({ message: 'Outsider is not a member of this chapter' })
    await expect(
      c.admin.chapters.appointLead({ chapterId: chapter.id, volunteerId: 999_999 }),
    ).rejects.toMatchObject(notFound)

    expect(await c.admin.chapters.removeLead({ chapterId: chapter.id })).toEqual({
      message: 'The chapter has no lead now',
    })
    await expect(c.admin.chapters.removeLead({ chapterId: chapter.id })).rejects.toMatchObject({
      message: 'This chapter has no lead',
    })
    expect(await actions(chapter.id)).toEqual([
      'LEAD_APPOINTED',
      'LEAD_REMOVED',
      'LEAD_APPOINTED',
      'LEAD_REMOVED',
    ])
  })

  it('moves a member to another chapter or the pool, taking away their role there', async () => {
    const c = clientAs(await createAdmin())
    const [from, to] = [await createChapter(), await createChapter()]
    const lead = await createChapterLead(from)
    const group = await prisma.localGroup.create({
      data: { name: 'Group', country: from.country, nationalChapterId: from.id },
    })
    await prisma.volunteer.update({ where: { id: lead.id }, data: { localGroupId: group.id } })
    await prisma.chapterTransferRequest.create({
      data: { volunteerId: lead.id, fromChapterId: from.id, toCountry: 'Elsewhere' },
    })

    await c.admin.chapters.reassign({ volunteerId: lead.id, chapterId: to.id })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: lead.id } })).toMatchObject({
      nationalChapterId: to.id,
      country: to.country,
      localGroupId: null,
    })
    expect(
      (await prisma.nationalChapter.findUniqueOrThrow({ where: { id: from.id } })).leadId,
    ).toBeNull()
    expect(
      (await prisma.chapterTransferRequest.findFirstOrThrow({ where: { volunteerId: lead.id } }))
        .status,
    ).toBe('cancelled')
    expect(await actions(from.id)).toEqual(['LEAD_REMOVED'])
    expect(await actions(to.id)).toEqual(['VOLUNTEER_REASSIGNED'])
    expect(await moveNotices(lead.id)).toEqual([`Moved: you're now in ${to.name}`])
    await vi.waitFor(() => expect(emails.to(lead.email!)).toHaveLength(1))
    expect(emails.lastTo(lead.email!).subject).toBe(`Moved: you're now in ${to.name}`)
    expect(emails.lastTo(lead.email!).html).toContain(`An admin moved you to ${to.name}.`)

    // Moving to where they already are changes nothing and tells nobody; the pool keeps the
    // country they gave.
    expect(await c.admin.chapters.reassign({ volunteerId: lead.id, chapterId: to.id })).toEqual({
      message: 'Already there',
    })
    expect(await actions(to.id)).toEqual(['VOLUNTEER_REASSIGNED'])
    expect(await moveNotices(lead.id)).toHaveLength(1)
    const deputy = await createChapterDeputy(to)
    await c.admin.chapters.reassign({ volunteerId: deputy.id, chapterId: null })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: deputy.id } })).toMatchObject({
      nationalChapterId: null,
      country: to.country,
    })
    expect(await prisma.chapterDeputy.findUnique({ where: { volunteerId: deputy.id } })).toBeNull()
    expect(await moveNotices(deputy.id)).toEqual(["Moved: you're now in the holding pool"])
    await vi.waitFor(() =>
      expect(emails.lastTo(deputy.email!).html).toContain('ask to join a chapter'),
    )

    await expect(
      c.admin.chapters.reassign({ volunteerId: 999_999, chapterId: to.id }),
    ).rejects.toMatchObject(notFound)
    await expect(
      c.admin.chapters.reassign({ volunteerId: lead.id, chapterId: 999_999 }),
    ).rejects.toMatchObject(notFound)
  })

  it("puts a moved member into one of the new chapter's local groups, and refuses any other", async () => {
    const c = clientAs(await createAdmin())
    const [from, to] = [await createChapter(), await createChapter()]
    const member = await createMember(from)
    const group = (chapter: { id: number; country: string }, name: string) =>
      prisma.localGroup.create({
        data: { name, country: chapter.country, nationalChapterId: chapter.id },
      })
    const theirs = await group(from, 'Old group')
    const target = await group(to, 'New group')
    const badRequest = { code: 'BAD_REQUEST' }

    for (const [chapterId, localGroupId] of [
      [to.id, theirs.id],
      [null, target.id],
      [to.id, 999_999],
    ] as const) {
      await expect(
        c.admin.chapters.reassign({ volunteerId: member.id, chapterId, localGroupId }),
      ).rejects.toMatchObject(badRequest)
    }
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: member.id } })).nationalChapterId,
    ).toBe(from.id)

    await c.admin.chapters.reassign({
      volunteerId: member.id,
      chapterId: to.id,
      localGroupId: target.id,
    })
    expect(await prisma.volunteer.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
      nationalChapterId: to.id,
      localGroupId: target.id,
    })
    const event = await prisma.chapterAuditEvent.findFirstOrThrow({
      where: { targetVolunteerId: member.id, action: 'VOLUNTEER_REASSIGNED' },
    })
    expect(event.details).toEqual({ fromChapterId: from.id, localGroupId: target.id })
    await vi.waitFor(() =>
      expect(emails.lastTo(member.email!).html).toContain(
        `An admin moved you to ${to.name}, in the local group New group.`,
      ),
    )

    // Already in that chapter, a group is refused rather than dropped on a move that does nothing.
    const other = await group(to, 'Other group')
    await expect(
      c.admin.chapters.reassign({
        volunteerId: member.id,
        chapterId: to.id,
        localGroupId: other.id,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'They are already in that chapter' })
    // A pooled member asked into a group with the pool is refused too.
    const pooled = await createVolunteer()
    await expect(
      c.admin.chapters.reassign({
        volunteerId: pooled.id,
        chapterId: null,
        localGroupId: target.id,
      }),
    ).rejects.toMatchObject(badRequest)

    // Placed from the pool, they had no chapter, so no role to lose.
    await c.admin.chapters.reassign({ volunteerId: pooled.id, chapterId: to.id })
    await vi.waitFor(() => expect(emails.to(pooled.email!)).toHaveLength(1))
    expect(emails.lastTo(pooled.email!).html).not.toContain('Any role')

    // Someone who chose In app for these hears in the Inbox only.
    const quiet = await createMember(from)
    await prisma.notificationPreference.create({
      data: { volunteerId: quiet.id, type: 'chapter_reassigned', delivery: 'in_app' },
    })
    await c.admin.chapters.reassign({ volunteerId: quiet.id, chapterId: to.id })
    expect(await moveNotices(quiet.id)).toEqual([`Moved: you're now in ${to.name}`])
    // A move sent after theirs has been emailed, so theirs would have been too.
    await c.admin.chapters.reassign({ volunteerId: pooled.id, chapterId: from.id })
    await vi.waitFor(() => expect(emails.to(pooled.email!)).toHaveLength(2))
    expect(emails.to(quiet.email!)).toEqual([])
  })
})

describe('admin.chapters for chapter staff', () => {
  it('lets a lead appoint and remove deputies in their own chapter only', async () => {
    const chapter = await createChapter()
    const other = await createChapter()
    const lead = await createChapterLead(chapter)
    const member = await createMember(chapter, { name: 'Mo' })
    const c = clientAs(lead)

    expect(
      await c.admin.chapters.appointDeputy({ chapterId: chapter.id, volunteerId: member.id }),
    ).toEqual({ message: 'Mo is now a deputy' })
    await expect(
      c.admin.chapters.appointDeputy({ chapterId: chapter.id, volunteerId: member.id }),
    ).rejects.toMatchObject({ message: 'Mo is already a deputy' })
    await expect(
      c.admin.chapters.appointDeputy({ chapterId: chapter.id, volunteerId: lead.id }),
    ).rejects.toMatchObject({ message: `${lead.name} already leads this chapter` })

    const page = await c.admin.chapters.get({ chapterId: chapter.id })
    expect(page).toMatchObject({ name: chapter.name, leadId: lead.id, canAppointDeputies: true })
    expect(page.members.map((m) => [m.id, m.role])).toEqual(
      expect.arrayContaining([
        [lead.id, 'LEAD'],
        [member.id, 'DEPUTY'],
      ]),
    )

    expect(
      await c.admin.chapters.removeDeputy({ chapterId: chapter.id, volunteerId: member.id }),
    ).toEqual({ message: 'Deputy removed' })
    await expect(
      c.admin.chapters.removeDeputy({ chapterId: chapter.id, volunteerId: member.id }),
    ).rejects.toMatchObject(notFound)

    // Another chapter is not theirs to see or run.
    await expect(c.admin.chapters.get({ chapterId: other.id })).rejects.toMatchObject(notFound)
    const theirs = await createMember(other)
    await expect(
      c.admin.chapters.appointDeputy({ chapterId: other.id, volunteerId: theirs.id }),
    ).rejects.toMatchObject(notFound)
    await expect(
      c.admin.chapters.appointLead({ chapterId: chapter.id, volunteerId: member.id }),
    ).rejects.toMatchObject(forbidden)
    expect(await actions(chapter.id)).toEqual(['DEPUTY_APPOINTED', 'DEPUTY_REMOVED'])
  })

  it('lets a deputy see the chapter but not change its staff', async () => {
    const chapter = await createChapter()
    const deputy = await createChapterDeputy(chapter)
    const member = await createMember(chapter)
    const c = clientAs(deputy)
    expect((await c.admin.chapters.get({ chapterId: chapter.id })).canAppointDeputies).toBe(false)
    await expect(
      c.admin.chapters.appointDeputy({ chapterId: chapter.id, volunteerId: member.id }),
    ).rejects.toMatchObject({ ...forbidden, message: 'Only the chapter lead appoints deputies' })
    await expect(
      c.admin.chapters.invite({ email: 'x@example.com', chapterId: chapter.id, role: 'DEPUTY' }),
    ).rejects.toMatchObject(forbidden)
    await expect(c.admin.chapters.list()).rejects.toMatchObject(forbidden)
    await expect(
      clientAs(member).admin.chapters.get({ chapterId: chapter.id }),
    ).rejects.toMatchObject(forbidden)
  })

  it('shows staff their own chapter’s history and a global admin anyone’s', async () => {
    const [mine, theirs] = [await createChapter(), await createChapter()]
    const lead = await createChapterLead(mine)
    const admin = clientAs(await createAdmin())
    await admin.admin.chapters.appointDeputy({
      chapterId: mine.id,
      volunteerId: (await createMember(mine, { name: 'Dee' })).id,
    })
    await admin.admin.chapters.appointLead({
      chapterId: theirs.id,
      volunteerId: (await createMember(theirs)).id,
    })

    const own = await clientAs(lead).admin.chapters.audit({ chapterId: theirs.id })
    expect(own).toEqual([
      expect.objectContaining({
        action: 'DEPUTY_APPOINTED',
        targetName: 'Dee',
        chapterName: mine.name,
      }),
    ])
    expect(
      (await admin.admin.chapters.audit({ chapterId: theirs.id })).map((e) => e.action),
    ).toEqual(['LEAD_APPOINTED'])
    expect((await admin.admin.chapters.audit({})).length).toBeGreaterThanOrEqual(2)
  })
})

describe('admin.chapters invites', () => {
  it('lets a lead invite deputies, and a global admin a lead', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const c = clientAs(lead)

    const sent = await c.admin.chapters.invite({
      email: 'New@Example.com',
      chapterId: chapter.id,
      role: 'DEPUTY',
    })
    expect(sent.message).toBe('Invite sent for new@example.com')
    expect(sent._dev_invite_url).toContain('/accept-invite?token=')
    expect(emails.lastTo('new@example.com')).toMatchObject({
      subject: `${lead.name} invited you to be a deputy lead of the ${chapter.name} chapter`,
    })
    await expect(
      c.admin.chapters.invite({ email: 'new@example.com', chapterId: chapter.id, role: 'DEPUTY' }),
    ).rejects.toMatchObject({ message: 'An invite is already pending for this email' })
    await expect(
      c.admin.chapters.invite({ email: 'lead@example.com', chapterId: chapter.id, role: 'LEAD' }),
    ).rejects.toMatchObject({ ...forbidden, message: 'Only a global admin appoints a lead' })

    const page = await c.admin.chapters.get({ chapterId: chapter.id })
    expect(page.invites).toEqual([
      expect.objectContaining({
        email: 'new@example.com',
        role: 'DEPUTY',
        invitedByName: lead.name,
      }),
    ])
    expect(page.invites[0]).not.toHaveProperty('inviteToken')

    const admin = clientAs(await createAdmin())
    await admin.admin.chapters.invite({
      email: 'boss@example.com',
      chapterId: chapter.id,
      role: 'LEAD',
    })
    expect(emails.lastTo('boss@example.com')!.html).toContain('Appoint deputies')
    expect(await actions(chapter.id)).toEqual(['ROLE_INVITE_SENT', 'ROLE_INVITE_SENT'])
  })

  it('lets the chapter’s lead or a global admin cancel a pending invite', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const otherLead = await createChapterLead(await createChapter())
    await clientAs(lead).admin.chapters.invite({
      email: 'cancel@example.com',
      chapterId: chapter.id,
      role: 'DEPUTY',
    })
    const [invite] = (await clientAs(lead).admin.chapters.get({ chapterId: chapter.id })).invites

    await expect(
      clientAs(otherLead).admin.chapters.revokeInvite({ id: invite.id }),
    ).rejects.toMatchObject(notFound)
    expect(await clientAs(lead).admin.chapters.revokeInvite({ id: invite.id })).toEqual({
      message: 'Invite revoked',
    })
    await expect(
      clientAs(lead).admin.chapters.revokeInvite({ id: invite.id }),
    ).rejects.toMatchObject(notFound)
  })
})
