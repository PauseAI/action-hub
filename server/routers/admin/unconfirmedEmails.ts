import { unconfirmedAccounts } from '@/lib/unconfirmed-emails'
import { adminProcedure } from '../../procedures'

export const adminUnconfirmedEmailsRouter = {
  /** unconfirmedAccounts (lib/unconfirmed-emails.ts). */
  list: adminProcedure.handler(() => unconfirmedAccounts()),
}
