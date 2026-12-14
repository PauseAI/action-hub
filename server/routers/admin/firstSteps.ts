import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import type { ChapterAccess } from '@/lib/chapter-access'
import { HttpUrlSchema } from '@/lib/schemas'
import {
  FIRST_STEP_BODY_MAX,
  FIRST_STEP_TITLE_MAX,
  canEditFirstSteps,
  scopeOf,
  scopeWhere,
  type FirstStepScope,
} from '@/lib/first-steps'
import { staffProcedure } from '../../procedures'

const FirstStepScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('everyone') }),
  z.object({ kind: z.literal('country'), country: z.string().min(1).max(100) }),
  z.object({ kind: z.literal('chapter'), chapterId: z.number().int() }),
])

const FirstStepFieldsSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Give it a title')
    .max(FIRST_STEP_TITLE_MAX, `Keep the title to ${FIRST_STEP_TITLE_MAX} characters`),
  body: z
    .string()
    .trim()
    .max(FIRST_STEP_BODY_MAX, `Keep the text to ${FIRST_STEP_BODY_MAX} characters`),
  url: HttpUrlSchema.refine((u) => u !== '', { message: 'Give it a link' }),
  // Left out of an edit, it stays as it was.
  onlyNewVolunteers: z.boolean().optional(),
})

const idInput = z.object({ id: z.number().int() })

/** Refused as not found, so a scope the caller does not run gives nothing away. */
function assertCanEdit(access: ChapterAccess, scope: FirstStepScope) {
  if (!canEditFirstSteps(access, scope)) {
    throw new ORPCError('NOT_FOUND', { message: 'First steps not found' })
  }
}

/** The task, if the caller may edit its scope. */
async function editableTask(access: ChapterAccess, id: number) {
  const task = await prisma.firstStep.findUnique({ where: { id } })
  if (!task || !canEditFirstSteps(access, scopeOf(task))) {
    throw new ORPCError('NOT_FOUND', { message: 'First step not found' })
  }
  return task
}

/** A scope's country or chapter must exist, or the row could never be shown. */
async function assertScopeExists(scope: FirstStepScope) {
  const found =
    scope.kind === 'everyone' ||
    (scope.kind === 'country'
      ? await prisma.country.findUnique({ where: { code: scope.country } })
      : await prisma.nationalChapter.findUnique({ where: { id: scope.chapterId } }))
  if (!found) throw new ORPCError('NOT_FOUND', { message: 'First steps not found' })
}

const fields = (input: z.infer<typeof FirstStepFieldsSchema>) => ({
  title: input.title,
  body: input.body || null,
  url: input.url,
  onlyNewVolunteers: input.onlyNewVolunteers,
})

export const adminFirstStepsRouter = {
  list: staffProcedure
    .input(z.object({ scope: FirstStepScopeSchema }))
    .handler(async ({ input, context }) => {
      assertCanEdit(context.access, input.scope)
      return prisma.firstStep.findMany({
        where: scopeWhere(input.scope),
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          title: true,
          body: true,
          url: true,
          enabled: true,
          onlyNewVolunteers: true,
        },
      })
    }),

  /** Every country and chapter with tasks of its own, for the global admin's scope picker. */
  scopes: staffProcedure.handler(async ({ context }) => {
    if (!context.access.globalAdmin) throw new ORPCError('FORBIDDEN')
    const rows = await prisma.firstStep.groupBy({
      by: ['country', 'nationalChapterId'],
      _count: { _all: true },
    })
    return rows.map((r) => ({ scope: scopeOf(r), count: r._count._all }))
  }),

  create: staffProcedure
    .input(FirstStepFieldsSchema.extend({ scope: FirstStepScopeSchema }))
    .handler(async ({ input, context }) => {
      assertCanEdit(context.access, input.scope)
      await assertScopeExists(input.scope)
      const where = scopeWhere(input.scope)
      const last = await prisma.firstStep.aggregate({ where, _max: { position: true } })
      const task = await prisma.firstStep.create({
        data: { ...where, ...fields(input), position: (last._max.position ?? -1) + 1 },
      })
      return { id: task.id, message: 'First step added' }
    }),

  update: staffProcedure
    .input(FirstStepFieldsSchema.extend({ id: z.number().int(), enabled: z.boolean() }))
    .handler(async ({ input, context }) => {
      await editableTask(context.access, input.id)
      await prisma.firstStep.updateMany({
        where: { id: input.id },
        data: { ...fields(input), enabled: input.enabled },
      })
      return { message: 'First step saved' }
    }),

  /** Swaps a task with its neighbour in its scope; at either end it stays put. */
  move: staffProcedure
    .input(idInput.extend({ direction: z.enum(['up', 'down']) }))
    .handler(async ({ input, context }) => {
      const task = await editableTask(context.access, input.id)
      const siblings = await prisma.firstStep.findMany({
        where: scopeWhere(scopeOf(task)),
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      const ids = siblings.map((s) => s.id)
      const from = ids.indexOf(task.id)
      const to = input.direction === 'up' ? from - 1 : from + 1
      if (to >= 0 && to < ids.length) {
        ;[ids[from], ids[to]] = [ids[to], ids[from]]
        // Renumbered from 0, which also mends ties left by concurrent adds. updateMany, as a
        // sibling removed meanwhile is no reason to fail.
        await prisma.$transaction(
          ids.map((id, position) =>
            prisma.firstStep.updateMany({ where: { id }, data: { position } }),
          ),
        )
      }
      return { message: 'First step moved' }
    }),

  remove: staffProcedure.input(idInput).handler(async ({ input, context }) => {
    await editableTask(context.access, input.id)
    await prisma.firstStep.deleteMany({ where: { id: input.id } })
    return { message: 'First step removed' }
  }),
}
