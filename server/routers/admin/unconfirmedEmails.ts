import { z } from 'zod'
import { unconfirmedAccounts } from '@/lib/unconfirmed-emails'
import { DIRECTORY_PAGE_SIZE } from '@/lib/pagination'
import { adminProcedure } from '../../procedures'

export const adminUnconfirmedEmailsRouter = {
  /** unconfirmedAccounts (lib/unconfirmed-emails.ts), a page at a time. */
  list: adminProcedure
    .input(
      z
        .object({
          limit: z.number().int().min(1).max(100).optional().default(DIRECTORY_PAGE_SIZE),
          offset: z.number().int().min(0).max(1_000_000).optional().default(0),
        })
        .optional()
        .default({ limit: DIRECTORY_PAGE_SIZE, offset: 0 }),
    )
    .handler(({ input }) => unconfirmedAccounts(input)),
}
