import { z } from 'zod'
import { OpportunitySource } from '@/generated/prisma/enums'
import {
  createOpportunity,
  OpportunityPatchSchema,
  OpportunitySchema,
  updateOpportunity,
} from '@/lib/opportunities-server'
import { adminProcedure } from '../../procedures'

export const adminOpportunitiesRouter = {
  create: adminProcedure.input(OpportunitySchema).handler(({ input, context }) =>
    createOpportunity(input, {
      source: OpportunitySource.PERSON,
      createdById: context.volunteer.id,
    }),
  ),

  /** Changes the fields given and leaves the rest. */
  update: adminProcedure
    .input(OpportunityPatchSchema.extend({ id: z.number().int() }))
    .handler(({ input: { id, ...patch } }) => updateOpportunity(id, patch)),
}
