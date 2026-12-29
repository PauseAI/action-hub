import Link from 'next/link'
import { SUPPORT_EMAIL } from '@/lib/support-email'

const WARNING =
  'p-4 rounded-lg mb-5 space-y-2 bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800'

/**
 * Tells someone `auth.me`'s `emailSuppressed` holds their mail back, and how to fix it: another
 * address (only with a password, as changeEmail refuses the rest), or support lifting it
 * (README, "Lifting an email suppression").
 */
export default function EmailDeliveryNotice({
  email,
  reason,
  hasPassword,
  changeHref,
}: {
  email: string
  reason: 'bounce' | 'complaint' | null | undefined
  hasPassword: boolean
  /** Where they can change their address; left out where the form is already on the page. */
  changeHref?: string
}) {
  if (!reason) return null
  return (
    <div role="status" className={WARNING}>
      <p className="m-0">
        <strong>We&apos;ve stopped emailing {email}.</strong>{' '}
        {reason === 'bounce'
          ? 'Our emails to it bounced back as undeliverable.'
          : 'One of our emails to it was marked as spam.'}{' '}
        {hasPassword
          ? "You won't get notifications, digests or password reset links by email."
          : "You won't get notifications or digests by email."}
      </p>
      {hasPassword && (
        <p className="m-0">
          To get them at another address,{' '}
          {changeHref ? (
            <Link href={changeHref} className="underline font-semibold">
              change your email address
            </Link>
          ) : (
            'change your email address below'
          )}
          .
        </p>
      )}
      <p className="m-0">
        If {email} works again, or the spam report was a mistake, write to{' '}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="underline font-semibold">
          {SUPPORT_EMAIL}
        </a>{' '}
        and we can start sending to it again.
      </p>
    </div>
  )
}
