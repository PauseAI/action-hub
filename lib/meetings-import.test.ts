import { beforeEach, describe, expect, it } from 'vitest'
import type { Volunteer } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { withoutAdminRights } from '@/lib/view-as'
import { outcome } from '@/test/access-matrix'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createMember,
  createTeam,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { anon, clientAs } from '@/test/rpc'

const fileOf = (...meetings: unknown[]) => JSON.stringify({ version: 1, meetings })
const entry = (title: string, overrides: object = {}) => ({
  title,
  startsAt: '2026-12-15T12:00:00+01:00',
  ...overrides,
})

let admin: Volunteer
let teamId: number
beforeEach(async () => {
  admin = await createAdmin()
  teamId = (await createTeam({ nationalChapterId: (await chapterFor('UK')).id })).id
})
const api = () => clientAs(admin).meetings
const run = (file: string) => api().runImport({ teamId, file })
const stored = () => prisma.meeting.findMany({ where: { teamId }, orderBy: { id: 'asc' } })
const results = (report: { result: string }[]) => report.map((e) => e.result)

describe('importing meetings', () => {
  it('previews, adds, and does nothing the second time, telling nobody', async () => {
    const notes = '- a\n  - b\n\n| x | y |\n| --- | --- |\n| 1 | 2 |\n\n- [x] done\n'
    const file = fileOf(
      entry('First', { attendees: 'Ann, a guest', place: ' ', notes }),
      entry('Second', { attendees: null }),
    )
    const notified = await prisma.notification.count()
    const preview = await api().previewImport({ teamId, file })
    expect(preview).toMatchObject([
      { number: 1, title: 'First', result: 'added', startsAt: new Date('2026-12-15T11:00:00Z') },
      { number: 2, title: 'Second', result: 'added' },
    ])
    expect(await stored()).toEqual([])

    expect(await run(file)).toEqual(preview)
    const added = await stored()
    expect(added).toMatchObject([
      { title: 'First', place: null, attendees: 'Ann, a guest', notes, createdById: admin.id },
      { title: 'Second', attendees: null, notes: '', updatedById: null },
    ])
    expect(results(await run(file))).toEqual(['here', 'here'])
    expect(await stored()).toEqual(added)
    expect(await prisma.notification.count()).toBe(notified)
    expect(emails.sent).toHaveLength(0)
  })

  it('never undoes an edit, and adds only what is new', async () => {
    await run(fileOf(entry('First', { notes: 'Old' })))
    await prisma.meeting.updateMany({ where: { teamId }, data: { notes: 'Edited here' } })
    const report = await run(fileOf(entry('First', { notes: 'Old' }), entry('Second')))
    expect(results(report)).toEqual(['here', 'added'])
    expect((await stored()).map((m) => m.notes)).toEqual(['Edited here', ''])
  })

  it('keeps meetings apart that share only a title, a time or another team', async () => {
    const other = await createTeam()
    await clientAs(admin).meetings.runImport({ teamId: other.id, file: fileOf(entry('Weekly')) })
    const report = await run(
      fileOf(
        entry('Weekly'),
        entry('Weekly', { startsAt: '2026-12-22T12:00:00+01:00' }),
        entry('Board'),
      ),
    )
    expect(results(report)).toEqual(['added', 'added', 'added'])
    expect(await stored()).toHaveLength(3)
  })

  it('calls two with the same title and time a clash, and imports neither nor anything else', async () => {
    // The same moment, written in two time zones.
    const file = fileOf(
      entry('Weekly', { notes: 'One' }),
      entry('Board'),
      entry(' Weekly ', { startsAt: '2026-12-15T11:00:00Z', notes: 'Two' }),
    )
    for (const report of [await api().previewImport({ teamId, file }), await run(file)]) {
      expect(report[2]).toMatchObject({
        number: 3,
        title: 'Weekly',
        result: 'problem',
        reason: expect.stringContaining('Meeting 1 in this file has the same title and start time'),
      })
    }
    expect(await stored()).toEqual([])
  })

  it.each([
    [entry(' '), ' ', /^title: Give it a title/],
    [entry('No zone', { startsAt: '2026-12-15T12:00:00' }), 'No zone', /^startsAt: .*time zone/],
    [entry('No such day', { startsAt: '2026-02-31T12:00:00Z' }), 'No such day', /^startsAt: /],
    [entry('Extra', { recording: 'x' }), 'Extra', /recording/],
    [entry('Long', { notes: 'x'.repeat(100_001) }), 'Long', /^notes: /],
    [entry('Odd', { notes: 'a\0b' }), 'Odd', /^notes: .*cannot be stored/],
    [entry('O\0dd'), 'O\0dd', /^title: .*cannot be stored/],
    [entry('Half', { notes: 'a \ud83d b' }), 'Half', /^notes: .*half of a character/],
    [entry('Half', { attendees: '\ude00' }), 'Half', /^attendees: .*half of a character/],
    [entry('Early', { startsAt: '0026-12-15T12:00:00Z' }), 'Early', /^startsAt: .*from 2000 to/],
    [entry('Late', { startsAt: '2206-12-15T12:00:00Z' }), 'Late', /^startsAt: .*to 2100/],
    [{ startsAt: '2026-12-15T12:00:00Z' }, null, /^title: /],
    [null, null, /./],
  ])('names a bad entry and why, and imports nothing (%#)', async (bad, title, reason) => {
    const [good, problem] = await run(fileOf(entry('Good'), bad))
    expect(good).toMatchObject({ title: 'Good', result: 'added' })
    expect(problem).toMatchObject({ number: 2, title, result: 'problem' })
    expect(problem.reason).toMatch(reason)
    expect(await stored()).toEqual([])
  })

  it('refuses a file that is not one', async () => {
    await expect(run('nope')).rejects.toMatchObject({ message: 'That file is not JSON' })
    for (const file of ['{}', '{"version":1,"meetings":[]}', '{"version":2,"meetings":[{}]}']) {
      await expect(run(file)).rejects.toMatchObject({
        message: expect.stringContaining('not a meetings export'),
      })
    }
    await expect(
      api().runImport({ teamId: 999_999, file: fileOf(entry('x')) }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('refuses a field it does not know beside the meetings', async () => {
    const file = JSON.stringify({ version: 1, meetings: [entry('First')], team: 'Core' })
    await expect(run(file)).rejects.toMatchObject({
      message: expect.stringMatching(/known: team$/),
    })
    expect(await stored()).toEqual([])
  })

  it('takes whole emoji, and a file up to 2 MB but no more', async () => {
    const full = { notes: `Done 😀 ${'x'.repeat(99_000)}` }
    const file = fileOf(...Array.from({ length: 20 }, (_, i) => entry(`Meeting ${i}`, full)))
    const padded = (length: number) => file + ' '.repeat(length - file.length)
    for (const act of [api().previewImport, api().runImport]) {
      await expect(act({ teamId, file: padded(2_000_001) })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
    }
    expect(await stored()).toEqual([])
    expect(await run(padded(2_000_000))).toHaveLength(20)
    expect((await stored())[0].notes).toBe(full.notes)
  })

  it('goes in once when the same file is imported twice at once', async () => {
    const file = fileOf(entry('First'), entry('Second'))
    const reports = await Promise.all([run(file), run(file)])
    expect(reports.map((r) => r[0].result).sort()).toEqual(['added', 'here'])
    expect(await stored()).toHaveLength(2)
  })

  it('is for global admins only', async () => {
    const uk = await chapterFor('UK')
    const member = await createMember(uk)
    await prisma.teamMembership.create({
      data: { teamId, volunteerId: member.id, role: 'leader' },
    })
    const clients = [
      clientAs(member),
      clientAs(await createChapterLead(uk)),
      clientAs(withoutAdminRights(admin), { viewingAsVolunteer: true }),
    ]
    const input = { teamId, file: fileOf(entry('First')) }
    for (const { meetings } of clients) {
      expect(await outcome(() => meetings.previewImport(input))).toBe('FORBIDDEN')
      expect(await outcome(() => meetings.runImport(input))).toBe('FORBIDDEN')
    }
    expect(await outcome(() => anon().meetings.runImport(input))).toBe('UNAUTHORIZED')
    expect(await stored()).toEqual([])
  })
})
