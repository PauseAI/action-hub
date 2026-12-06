'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { useMutation, useQuery } from '@tanstack/react-query'
import { orpc } from '@/lib/orpc'
import Button from '@/components/Button'
import { H1 } from '@/components/Heading'
import { P } from '@/components/Text'
import { SECTION_CARD } from '@/lib/ui-classes'

const CARD = `${SECTION_CARD} text-center`

/**
 * Where the link confirming a member's Luma email lands, signed in or not. It asks before
 * confirming, so a mail scanner that follows the link confirms nothing.
 */
function LumaEmailContent() {
  const token = useSearchParams().get('token') ?? ''
  const pending = useQuery({
    ...orpc.onboarding.lumaEmailByToken.queryOptions({ input: { token } }),
    enabled: Boolean(token),
    retry: false,
  })
  const confirm = useMutation(orpc.onboarding.confirmLumaEmail.mutationOptions())

  if (confirm.isSuccess) {
    return (
      <div className={CARD}>
        <H1>Thank you</H1>
        <P className="text-text-light mt-4">{confirm.data.message}</P>
      </div>
    )
  }
  const failed = pending.error ?? confirm.error
  if (!token || failed) {
    return (
      <div className={CARD}>
        <H1>This link doesn&apos;t work</H1>
        <P role="alert" className="text-error mt-4">
          {failed instanceof Error ? failed.message : 'The link is missing its code'}
        </P>
      </div>
    )
  }
  if (!pending.data) return null
  return (
    <div className={CARD}>
      <H1>Is this your Luma account?</H1>
      <P className="text-text-light mt-4">
        {pending.data.lumaEmail} was given as {pending.data.name}&apos;s Luma account. Once
        confirmed, it is added as a host of the PauseAI welcome calls they host, able to manage them
        and see who has registered.
      </P>
      <Button
        className="mt-6"
        disabled={confirm.isPending}
        onClick={() => confirm.mutate({ token })}
      >
        Confirm
      </Button>
    </div>
  )
}

export default function LumaEmailPage() {
  return (
    <main className="container py-5 pb-15">
      <div className="max-w-lg mx-auto">
        <Suspense fallback={null}>
          <LumaEmailContent />
        </Suspense>
      </div>
    </main>
  )
}
