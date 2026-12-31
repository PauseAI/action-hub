'use client'

import { Suspense, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useMutation, useQuery } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H1 } from '@/components/Heading'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import { useAuth } from '@/lib/auth-context'
import { leaveTo } from '@/lib/leave-to'
import { orpc } from '@/lib/orpc'
import { canManageOpportunities } from '@/lib/permissions'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

export default function AuthorizePage() {
  return (
    <Suspense>
      <Authorize />
    </Suspense>
  )
}

/** Where Claude sends someone to sign in and say what it may do here. */
function Authorize() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const showToast = useToast()
  const { user, loading } = useAuth()
  const input = Object.fromEntries(searchParams)
  const request = useQuery(orpc.claude.signInRequest.queryOptions({ input, retry: false }))
  const handlers = {
    onSuccess: ({ redirectTo }: { redirectTo: string }) => leaveTo(redirectTo),
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
  }
  const approve = useMutation({ ...orpc.claude.approve.mutationOptions(), ...handlers })
  const decline = useMutation({ ...orpc.claude.decline.mutationOptions(), ...handlers })

  const signedOut = !loading && !user && request.isSuccess
  useEffect(() => {
    if (signedOut) {
      const here = `/oauth/authorize?${searchParams}`
      router.replace(`/login?${new URLSearchParams({ next: here })}`)
    }
  }, [signedOut, searchParams, router])

  if (request.isError) {
    return (
      <main className="container py-5 pb-15">
        <H1>Claude can&apos;t connect</H1>
        <P>
          {request.error instanceof Error && request.error.message} Close this page and try again
          from Claude.
        </P>
      </main>
    )
  }
  if (loading || !user || !request.data) return <PageLoading />

  const busy = approve.isPending || approve.isSuccess || decline.isPending || decline.isSuccess
  return (
    <main className="container py-5 pb-15">
      <div className={`${SECTION_CARD} mx-auto max-w-xl`}>
        <H1>Connect Claude to Action Hub?</H1>
        {canManageOpportunities(user) ? (
          <>
            <P>
              You are signed in as <strong className="font-semibold">{user.name}</strong>. What
              Claude does here will be in your name. It will be able to:
            </P>
            <ul className="mb-3 list-disc pl-6">
              {request.data.permissions.map((can) => (
                <li key={can}>{can}</li>
              ))}
            </ul>
            <P>
              It can&apos;t see members&apos; details or do anything else in Action Hub. You will be
              sent back to <strong className="font-semibold">{request.data.returnsTo}</strong>.
            </P>
            <P className="text-text-light">
              Only allow this if you have just asked Claude to connect. You can disconnect it at any
              time under Opportunities, Connect Claude.
            </P>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => approve.mutate(input)}>
                Allow
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => decline.mutate(input)}>
                Don&apos;t allow
              </Button>
            </div>
          </>
        ) : (
          <>
            <P>
              You are signed in as <strong className="font-semibold">{user.name}</strong>, who
              doesn&apos;t run Opportunities. Ask a global admin to make you a Global community
              organiser, then connect again from Claude.
            </P>
            <Button variant="secondary" disabled={busy} onClick={() => decline.mutate(input)}>
              Back to Claude
            </Button>
          </>
        )}
      </div>
    </main>
  )
}
