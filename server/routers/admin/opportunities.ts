import { z } from 'zod'
import { OpportunitySource } from '@/generated/prisma/enums'
import {
  createOpportunity,
  OpportunityPatchSchema,
  OpportunitySchema,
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
}
