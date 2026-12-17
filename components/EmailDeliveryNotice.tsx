import Link from 'next/link'

const WARNING =
  'p-4 rounded-lg mb-5 bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800'

/**
 * Tells someone that mail to their address is held back after SES reported a hard bounce or a
 * spam complaint (`auth.me`'s `emailSuppressed`), so they can switch to an address that works.
 * Renders nothing while their mail is going out.
 */
export default function EmailDeliveryNotice({
  email,
  reason,
  changeHref,
}: {
  email: string
  reason: 'bounce' | 'complaint' | null | undefined
  /** Where they can change their address; left out where the form is already on the page. */
  changeHref?: string
}) {
  if (!reason) return null
  return (
    <div role="status" className={WARNING}>
      <strong>We&apos;ve stopped emailing {email}.</strong>{' '}
      {reason === 'bounce'
        ? 'Our emails to it bounced back as undeliverable.'
        : 'One of our emails to it was marked as spam.'}{' '}
      Until you change it, you won&apos;t get notifications, digests or password reset links by
      email.{' '}
      {changeHref ? (
        <Link href={changeHref} className="underline font-semibold">
          Change your email address
        </Link>
      ) : (
        'Change your email address below'
      )}
      .
    </div>
  )
}
