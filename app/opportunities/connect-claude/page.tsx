'use client'

import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'
import { formatDate, friendlyDate } from '@/lib/format-date'
import { useRequireOpportunityManager } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

const CARD = `${SECTION_CARD} mb-5 overflow-hidden wrap-break-word`

const External = (props: { href: string; children: React.ReactNode }) => (
  <TextLink {...props} target="_blank" rel="noopener noreferrer" />
)

/** How to connect Claude, whether it is connected, and when it last was. */
export default function ConnectClaudePage() {
  const { user, loading } = useRequireOpportunityManager()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const { data, isError, refetch } = useQuery({
    ...orpc.claude.connections.queryOptions(),
    enabled: !!user,
    // So that someone testing the connection sees it work.
    refetchInterval: 5000,
  })
  const handlers = {
    onSuccess: (r: { message: string }) => {
      showToast(r.message, 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.claude.connections.key() })
    },
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
  }
  const disconnect = useMutation({ ...orpc.claude.disconnect.mutationOptions(), ...handlers })
  const keep = useMutation({ ...orpc.claude.keep.mutationOptions(), ...handlers })
  if (loading || !user) return <PageLoading />

  return (
    <main className="container py-5 pb-15">
      <Link href="/opportunities" className="mb-4 block text-sm text-primary-text underline">
        ← All opportunities
      </Link>
      <H1>Connect Claude</H1>
      <P className="text-text-light">
        Let your Claude read, add and update opportunities, including in scheduled tasks. It acts in
        your name, and can&apos;t reach anything else in Action Hub.
      </P>
      {!data ? (
        isError ? (
          <LoadFailed what="your connections" onRetry={refetch} />
        ) : (
          <P role="status">Loading…</P>
        )
      ) : (
        <>
          <section aria-labelledby="connections" className={CARD}>
            <H2 id="connections">Your connection</H2>
            {data.connections.length === 0 ? (
              <P className="mb-0">Not connected yet. Follow the steps below.</P>
            ) : (
              <ul className="m-0 list-none p-0">
                {data.connections.map((c) => (
                  <li key={c.id} className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span>
                      <strong className="font-semibold">
                        {c.lastUsedAt
                          ? `Last connected ${friendlyDate(c.lastUsedAt)}`
                          : 'Connected, not used yet'}
                      </strong>
                      <span className="block text-sm text-text-light">
                        Allowed {formatDate(c.createdAt)}. Ends {formatDate(c.approvedUntil)}.
                      </span>
                    </span>
                    {c.endsSoon && (
                      <Button
                        size="sm"
                        disabled={keep.isPending}
                        onClick={() => keep.mutate({ id: c.id })}
                      >
                        Keep for another year
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="warning"
                      disabled={disconnect.isPending}
                      onClick={() => disconnect.mutate({ id: c.id })}
                    >
                      Disconnect
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="address" className={CARD}>
            <H2 id="address">Action Hub&apos;s address for Claude</H2>
            <div className="flex flex-wrap items-center gap-3">
              <code className="rounded-lg bg-accent px-3 py-2">{data.address}</code>
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await navigator.clipboard.writeText(data.address)
                  showToast('Address copied', 'success')
                }}
              >
                Copy
              </Button>
            </div>
          </section>

          <section aria-labelledby="team-steps" className={CARD}>
            <H2 id="team-steps">On a Team or Enterprise plan</H2>
            <P>Once, an Owner of your organisation&apos;s Claude:</P>
            <ol className="mb-3 list-decimal pl-6">
              <li>
                Opens{' '}
                <External href="https://claude.ai/admin-settings/connectors">
                  Organization settings, Connectors
                </External>
                .
              </li>
              <li>Chooses Add, then a custom connector. If asked for a type, Web.</li>
              <li>Pastes the address above, and names it Action Hub.</li>
              <li>Leaves the sign-in settings as Claude detects them, and chooses Add.</li>
            </ol>
            <P>Then you, and each person who will use it:</P>
            <ol className="mb-0 list-decimal pl-6">
              <li>
                Open{' '}
                <External href="https://claude.ai/customize/connectors/yours">
                  your connectors
                </External>{' '}
                in Claude.
              </li>
              <li>Find Action Hub, and choose Connect.</li>
              <li>Action Hub opens. Sign in if asked, then choose Allow.</li>
            </ol>
          </section>

          <section aria-labelledby="own-steps" className={CARD}>
            <H2 id="own-steps">On your own plan</H2>
            <ol className="mb-0 list-decimal pl-6">
              <li>
                Open <External href="https://claude.ai/customize/connectors">Connectors</External>{' '}
                in Claude, and choose Add, then Add custom connector.
              </li>
              <li>Paste the address above, and name it Action Hub.</li>
              <li>Leave the sign-in settings as Claude detects them, and choose Add.</li>
              <li>Choose Connect. Action Hub opens. Sign in if asked, then choose Allow.</li>
            </ol>
          </section>

          <section aria-labelledby="test" className={CARD}>
            <H2 id="test">Test it</H2>
            <P className="mb-0">
              Ask Claude: “What opportunities are there for Ireland in Action Hub?” Within a few
              seconds, this page should say it last connected just now.
            </P>
          </section>
        </>
      )}
    </main>
  )
}
