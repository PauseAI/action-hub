import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runOpportunityEmailsJob } from '@/jobs/opportunity-emails'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createMember,
  createOpportunity,
  createOrganiser,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { clientAs } from '@/test/rpc'

const settings = (opportunityEmailTo: string | null, opportunityEmailReplyTo: string | null) =>
  prisma.platformSettings.update({
    where: { id: 1 },
    data: { opportunityEmailTo, opportunityEmailReplyTo },
  })

beforeEach(async () => {
  await prisma.opportunityEmail.deleteMany()
  await settings('group@example.org', 'team@example.org')
})

const mine = async () => {
  const api = clientAs(
    await createOrganiser(undefined, { name: 'Olu Organiser' }),
  ).opportunityEmails
  const { emails: all } = await api.current()
  const of = (kind: 'LEADS' | 'GLOBAL') => all.find((e) => e.kind === kind)!
  return { api, leads: of('LEADS'), global: of('GLOBAL') }
}
const TO = { to: 'group@example.org', replyTo: 'team@example.org' }
/** What pressing Send says: the version on the screen, and who the dialog named. */
const go = (e: { id: number; updatedAt: Date }, recipients = TO) => ({ ...seen(e), ...recipients })
const seen = (e: { id: number; updatedAt: Date }) => ({ id: e.id, basedOn: e.updatedAt })

describe('the weekly job', () => {
  it('writes both emails once a week, from the Monday, and sends nothing', async () => {
    await createOpportunity({ title: 'For everyone', importance: 'HIGH' })
    await createOpportunity({ title: 'Only suggested', confirmedAt: null })
    expect(await runOpportunityEmailsJob(new Date('2027-01-11T08:00:00Z'))).toEqual({ written: 2 })
    expect(await runOpportunityEmailsJob(new Date('2027-01-14T08:00:00Z'))).toEqual({ written: 0 })
    expect(await runOpportunityEmailsJob(new Date('2027-01-18T08:00:00Z'))).toEqual({ written: 2 })
    const [leads] = await prisma.opportunityEmail.findMany({
      where: { kind: 'LEADS' },
      orderBy: { week: 'asc' },
    })
    expect(leads.week.toISOString()).toBe('2027-01-11T00:00:00.000Z')
    expect(leads.body).toContain('For everyone')
    expect(leads.body).not.toContain('Only suggested')
    expect(leads.discordText).toContain('Opportunities this week')
    expect(emails.sent).toHaveLength(0)
  })
})

describe('checking an email', () => {
  it('saves edits, and refuses ones made from an old version', async () => {
    const { api, leads } = await mine()
    const edit = { ...seen(leads), subject: 'Mine', emailBody: 'Edited', discordText: 'Short' }
    await api.save(edit)
    await expect(api.save({ ...edit, subject: 'Late' })).rejects.toMatchObject({ code: 'CONFLICT' })
    const again = (await api.current()).emails.find((e) => e.kind === 'LEADS')!
    expect(again).toMatchObject({ subject: 'Mine', body: 'Edited', discordText: 'Short' })
    await createOpportunity({ title: 'Added since', importance: 'HIGH' })
    await api.rewrite(seen(again))
    const rewritten = (await api.current()).emails.find((e) => e.kind === 'LEADS')!
    expect(rewritten.body).toContain('Added since')
    await expect(api.save({ ...edit, id: 999_999 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('is for whoever runs Opportunities, every part of it', async () => {
    const { leads, global } = await mine()
    const lead = await createChapterLead(await chapterFor('Ireland'))
    for (const person of [lead, await createMember(await chapterFor('France'))]) {
      const api = clientAs(person).opportunityEmails
      for (const act of [
        () => api.current(),
        () => api.save({ ...seen(leads), subject: 'x', emailBody: 'x', discordText: null }),
        () => api.rewrite(seen(leads)),
        () => api.send(go(global)),
      ]) {
        await expect(act()).rejects.toMatchObject({ code: 'FORBIDDEN' })
      }
    }
    expect(emails.sent).toHaveLength(0)
  })
})

describe("sending PauseAI Global's", () => {
  it('goes to its one address, as it was checked, once', async () => {
    const { api, global } = await mine()
    await api.save({
      ...seen(global),
      subject: 'This week',
      emailBody: '## Do now\n\n**One** ![x](https://bad.test/x.png)',
      discordText: null,
    })
    await expect(api.send(go(global))).rejects.toMatchObject({ code: 'CONFLICT' })
    const checked = (await api.current()).emails.find((e) => e.kind === 'GLOBAL')!
    const results = await Promise.allSettled([api.send(go(checked)), api.send(go(checked))])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(emails.sent.map((e) => e.to)).toEqual(['group@example.org'])
    expect(emails.last).toMatchObject({ subject: 'This week', replyTo: 'team@example.org' })
    expect(emails.last!.html).toContain('<strong>One</strong>')
    expect(emails.last!.html).not.toContain('bad.test')

    const { emails: after } = await api.current()
    const sent = after.find((e) => e.kind === 'GLOBAL')!
    expect(sent.sentBy?.name).toBe('Olu Organiser')
    for (const act of [
      () => api.send(go(sent)),
      () => api.rewrite(seen(sent)),
      () => api.save({ ...seen(sent), subject: 'x', emailBody: 'x', discordText: null }),
    ]) {
      await expect(act()).rejects.toMatchObject({ message: 'This email has already been sent' })
    }
  })

  it('says why it was refused, and can be tried again', async () => {
    const { api, global } = await mine()
    const deliver = vi.spyOn(emails, 'deliver')
    deliver.mockResolvedValueOnce({ accepted: false, provider: 'ses', reason: 'bounce' })
    await expect(api.send(go(global))).rejects.toMatchObject({
      message:
        'Nothing was sent. The address is suppressed, because an earlier email to it bounced.',
    })
    deliver.mockRestore()
    const retry = (await api.current()).emails.find((e) => e.kind === 'GLOBAL')!
    expect(retry.sentAt).toBeNull()
    expect(await api.send(go(retry))).toEqual({ message: 'Sent to group@example.org' })
    expect(emails.last.once).toBe(true)
  })

  it('says it may have gone when no clear answer came', async () => {
    const { api, global } = await mine()
    const deliver = vi.spyOn(emails, 'deliver')
    const unclear = { message: expect.stringContaining('It may have gone. Check the group') }
    for (const reason of ['unavailable', 'unknown'] as const) {
      deliver.mockResolvedValueOnce({ accepted: false, provider: 'ses', reason })
      await expect(api.send(go(global))).rejects.toMatchObject(unclear)
    }
    deliver.mockRestore()
    emails.failNext()
    await expect(api.send(go(global))).rejects.toMatchObject(unclear)
  })

  it('is refused when who gets it has changed since the dialog named them', async () => {
    const { api, global } = await mine()
    await settings('all@example.org', 'team@example.org')
    await expect(api.send(go(global))).rejects.toMatchObject({ code: 'CONFLICT' })
    await settings('group@example.org', 'other@example.org')
    await expect(api.send(go(global))).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(emails.sent).toHaveLength(0)
  })

  it('is not marked as sent when the server stops part way', async () => {
    const { api, global } = await mine()
    const deliver = vi.spyOn(emails, 'deliver').mockImplementation(async () => {
      // What anyone else sees while it is going out, and after a crash.
      const row = await prisma.opportunityEmail.findUniqueOrThrow({ where: { id: global.id } })
      expect(row.sentAt).toBeNull()
      return { accepted: true } as never
    })
    await api.send(go(global))
    expect(deliver).toHaveBeenCalledTimes(1)
    deliver.mockRestore()
  })

  it("waits for its settings, and never sends the leads'", async () => {
    const { api, leads, global } = await mine()
    await expect(api.send(go(leads))).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    for (const [to, replyTo] of [
      [null, 'team@example.org'],
      ['a@example.org', null],
    ]) {
      await settings(to, replyTo)
      expect((await api.current()).recipients).toBeNull()
      await expect(api.send(go(global))).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    }
    expect(emails.sent).toHaveLength(0)
  })

  it('takes one address for each setting, from a global admin', async () => {
    const admin = clientAs(await createAdmin()).admin.platformSettings
    expect(
      await admin.update({
        opportunityEmailTo: 'group@example.org',
        opportunityEmailReplyTo: 'c@example.org',
      }),
    ).toMatchObject({ opportunityEmailTo: 'group@example.org' })
    for (const bad of ['nobody', 'a@example.org, b@example.org']) {
      await expect(admin.update({ opportunityEmailTo: bad })).rejects.toThrow()
      await expect(admin.update({ opportunityEmailReplyTo: bad })).rejects.toThrow()
    }
    expect(
      await admin.update({ opportunityEmailTo: '', opportunityEmailReplyTo: '' }),
    ).toMatchObject({ opportunityEmailTo: null, opportunityEmailReplyTo: null })
    const notAdmin = clientAs(await createOrganiser()).admin.platformSettings
    await expect(notAdmin.update({ opportunityEmailTo: 'x@example.org' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })
})
