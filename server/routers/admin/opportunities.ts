import { z } from 'zod'
import { OpportunitySource } from '@/generated/prisma/enums'
import { LONGER_FIELDS } from '@/lib/input-limits'
import {
  createOpportunity,
  OpportunityPatchSchema,
  OpportunitySchema,
  recordAnswer,
  RecordAnswerSchema,
  saveOpportunity,
  SaveOpportunitySchema,
  updateOpportunity,
} from '@/lib/opportunities-server'
import { importOpportunities } from '@/lib/opportunities-import'
import { answerRecorderProcedure, opportunityManagerProcedure } from '../../procedures'

const ImportInput = z.object({ file: z.string().max(LONGER_FIELDS.file) })

export const adminOpportunitiesRouter = {
  create: opportunityManagerProcedure.input(OpportunitySchema).handler(({ input, context }) =>
    createOpportunity(input, {
      source: OpportunitySource.PERSON,
      createdById: context.volunteer.id,
    }),
  ),

  /** Changes the fields given and leaves the rest. */
  update: opportunityManagerProcedure
    .input(OpportunityPatchSchema.extend({ id: z.number().int() }))
    .handler(({ input: { id, ...patch } }) => updateOpportunity(id, patch)),

  /** Adds or updates one as a scan does, matched on its `externalRef` or id. */
  save: opportunityManagerProcedure.input(SaveOpportunitySchema).handler(({ input, context }) =>
    saveOpportunity(input, {
      source: OpportunitySource.SCAN,
      createdById: context.volunteer.id,
    }),
  ),

  /** Records an answer a chapter gave elsewhere, where it has none here. */
  recordAnswer: answerRecorderProcedure
    .input(RecordAnswerSchema)
    .handler(async ({ input, context }) => {
      await recordAnswer(input, context.volunteer.id)
      return { message: 'Answer recorded' }
    }),

  /** What importing a file would do, entry by entry, writing nothing. */
  previewImport: opportunityManagerProcedure
    .input(ImportInput)
    .handler(({ input, context }) => importOpportunities(input.file, context.volunteer.id, true)),

  /** Imports a file (lib/opportunities-import.ts) and reports what came of each entry. */
  runImport: opportunityManagerProcedure
    .input(ImportInput)
    .handler(({ input, context }) => importOpportunities(input.file, context.volunteer.id, false)),
}
