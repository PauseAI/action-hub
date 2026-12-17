import Link from 'next/link'

const WARNING =
  'p-4 rounded-lg mb-5 bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800'

/** Tells someone `auth.me`'s `emailSuppressed` holds their mail back, and how to fix it. */
export default function EmailDeliveryNotice({
  email,
  reason,
  hasPassword,
  changeHref,
}: {
  email: string
  reason: 'bounce' | 'complaint' | null | undefined
  /** Without a password (Google sign-in), only an admin can change their address. */
  hasPassword: boolean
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
      {!hasPassword ? (
        'Ask an admin to change your email address'
      ) : changeHref ? (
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
