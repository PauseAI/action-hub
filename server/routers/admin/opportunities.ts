import { z } from 'zod'
import { OpportunitySource } from '@/generated/prisma/enums'
import {
  createOpportunity,
  OpportunityPatchSchema,
  OpportunitySchema,
  saveOpportunity,
  SaveOpportunitySchema,
  updateOpportunity,
} from '@/lib/opportunities-server'
import { opportunityManagerProcedure } from '../../procedures'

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
  save: adminProcedure.input(SaveOpportunitySchema).handler(({ input, context }) =>
    saveOpportunity(input, {
      source: OpportunitySource.SCAN,
      createdById: context.volunteer.id,
    }),
  ),
}
