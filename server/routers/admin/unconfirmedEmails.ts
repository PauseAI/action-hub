import { unconfirmedAccounts } from '@/lib/unconfirmed-emails'
import { adminProcedure } from '../../procedures'

export const adminUnconfirmedEmailsRouter = {
  /** Approved accounts whose email is not confirmed, and what they are part of. */
  list: adminProcedure.handler(() => unconfirmedAccounts()),
}
