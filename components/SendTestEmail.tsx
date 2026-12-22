'use client'

import { ORPCError } from '@orpc/client'
import { useMutation } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import { orpc } from '@/lib/orpc'

/** Lets a global admin check that sending works, by emailing `email`, their own address. */
export default function SendTestEmail({ email }: { email: string | null | undefined }) {
  const send = useMutation(orpc.admin.emailPreview.sendTest.mutationOptions())
  const result = send.data

  return (
    <section
      aria-labelledby="test-email-heading"
      className="border-b border-brand-border py-8 wrap-anywhere"
    >
      <H2 id="test-email-heading" className="mt-0 mb-1 text-lg text-brand-text">
        Send a test email
      </H2>
      <P className="text-text-light text-sm mb-4">
        Sends one short email to your own address, <strong>{email}</strong>, the way every other
        email is sent.
      </P>
      <Button variant="secondary" disabled={send.isPending} onClick={() => send.mutate(undefined)}>
        {send.isPending ? 'Sending…' : 'Send test email'}
      </Button>
      {result?.accepted && (
        <div role="status" className="mt-4 text-sm">
          {result.provider === 'stub' ? (
            <P className="m-0">
              Email is stubbed on this server: the message was written to a file and nothing was
              sent.
            </P>
          ) : (
            <P className="m-0 text-success">
              <strong>{result.provider} accepted the email.</strong> It should arrive within a few
              minutes; check your spam folder too.
            </P>
          )}
          {result.messageId && (
            <P className="mt-1 mb-0 text-text-light">
              Message ID: <code>{result.messageId}</code>
            </P>
          )}
        </div>
      )}
      {result && !result.accepted && (
        <P role="alert" className="mt-4 mb-0 text-sm text-error">
          <strong>Not sent{result.provider !== 'none' && ` (${result.provider})`}.</strong>{' '}
          {result.reason}
        </P>
      )}
      {send.isError && (
        <P role="alert" className="mt-4 mb-0 text-sm text-error">
          {send.error instanceof ORPCError
            ? send.error.message
            : 'Could not reach Action Hub. Check your connection and try again.'}
        </P>
      )}
    </section>
  )
}
