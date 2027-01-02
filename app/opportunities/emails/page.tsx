'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ORPCError } from '@orpc/client'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import { H1, H2 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import Markdown from '@/components/Markdown'
import PageLoading from '@/components/PageLoading'
import Tabs from '@/components/Tabs'
import { P } from '@/components/Text'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import { formatDateTime } from '@/lib/format-date'
import { useRequireOpportunityManager } from '@/lib/hooks/auth'
import { lastOpportunityList } from '@/lib/hooks/opportunity-filters'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { formatDay, todayUtc } from '@/lib/opportunities'
import { UNCLEAR_SEND } from '@/lib/opportunity-emails'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Current = InferRouterOutputs<AppRouter>['opportunityEmails']['current']
type Email = Current['emails'][number]

const dayOf = (date: Date) => date.toISOString().slice(0, 10)
const seen = (email: Email) => ({ id: email.id, basedOn: email.updatedAt })

/** The codes Action Hub refuses a send with, before anything has gone. */
const REFUSALS = [
  'BAD_REQUEST',
  'CONFLICT',
  'FORBIDDEN',
  'NOT_FOUND',
  'UNAUTHORIZED',
  'UNPROCESSABLE_CONTENT',
]
/** Any other error, such as a host's for a server that stopped, leaves it unclear. */
const wasRefused = (err: unknown): err is ORPCError<string, unknown> =>
  err instanceof ORPCError && REFUSALS.includes(err.code)

/** What a change to an email shares: a toast, and the latest version whatever came of it. */
function useEmailChange() {
  const showToast = useToast()
  const queryClient = useQueryClient()
  return {
    onSuccess: (r: { message: string }) => showToast(r.message, 'success'),
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: orpc.opportunityEmails.key() }),
  }
}

function EmailForm({ email, onDone }: { email: Email; onDone: () => void }) {
  const change = useEmailChange()
  // Kept from when the form opened, so that a save says when someone else's came first.
  const [opened] = useState(email)
  const [subject, setSubject] = useState(email.subject)
  const [body, setBody] = useState(email.body)
  const [discordText, setDiscordText] = useState(email.discordText)
  const save = useMutation({
    ...orpc.opportunityEmails.save.mutationOptions(),
    ...change,
    onSuccess: async (r) => {
      change.onSuccess(r)
      await change.onSettled()
      onDone()
    },
  })
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({ ...seen(opened), subject, emailBody: body, discordText })
      }}
    >
      <div>
        <FormLabel htmlFor={`${email.kind}-subject`}>Subject</FormLabel>
        <Input
          id={`${email.kind}-subject`}
          required
          maxLength={200}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </div>
      <div>
        <FormLabel htmlFor={`${email.kind}-body`}>Email</FormLabel>
        <Textarea
          id={`${email.kind}-body`}
          required
          rows={20}
          maxLength={LONGER_FIELDS.emailBody}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <P className="mt-1 mb-0 text-sm text-text-light">
          Markdown works here: headings, lists, bold and links.
        </P>
      </div>
      {discordText !== null && (
        <div>
          <FormLabel htmlFor={`${email.kind}-discord`}>For Discord</FormLabel>
          <Textarea
            id={`${email.kind}-discord`}
            rows={8}
            maxLength={LONGER_FIELDS.discordText}
            value={discordText}
            onChange={(e) => setDiscordText(e.target.value)}
          />
        </div>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

function EmailPanel({ email, recipients }: { email: Email; recipients: Current['recipients'] }) {
  const showToast = useToast()
  const change = useEmailChange()
  const preview = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState(false)
  // The version on the screen when the dialog opened, which is the one acted on.
  const [asking, setAsking] = useState<{
    to: 'rewrite' | 'send'
    email: Email
    recipients: Current['recipients']
  } | null>(null)
  const after = {
    ...change,
    onSettled: () => {
      setAsking(null)
      return change.onSettled()
    },
  }
  const rewrite = useMutation({ ...orpc.opportunityEmails.rewrite.mutationOptions(), ...after })
  const send = useMutation({
    ...orpc.opportunityEmails.send.mutationOptions(),
    ...after,
    // Said on the page instead, for as long as it takes to check.
    onError: undefined,
  })
  const isLeads = email.kind === 'LEADS'

  const copy = async (write: () => Promise<void>) => {
    try {
      await write()
      showToast('Copied', 'success')
    } catch {
      showToast('Could not copy. Select the text and copy it by hand.', 'error')
    }
  }
  /** As it looks, for a mail program, and as it was written, for anything else. */
  const copyEmail = () =>
    navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([preview.current!.innerHTML], { type: 'text/html' }),
        'text/plain': new Blob([email.body], { type: 'text/plain' }),
      }),
    ])

  if (editing) return <EmailForm email={email} onDone={() => setEditing(false)} />
  return (
    <>
      {email.sentAt ? (
        <P>
          Sent by {email.sentBy?.name ?? 'someone who has left'}, {formatDateTime(email.sentAt)}.
        </P>
      ) : isLeads ? (
        <P className="text-text-light">
          Check it, then copy it. Paste it into the mailing list: Action Hub does not send this one.
        </P>
      ) : recipients ? (
        <P className="text-text-light">Nothing goes out until you press Send.</P>
      ) : (
        <P className="text-text-light">
          A global admin needs to say who gets it, and where replies go, in Platform settings.
        </P>
      )}
      {!email.sentAt && dayOf(email.updatedAt) < todayUtc() && (
        <P>
          <strong className="font-semibold">
            Last changed on {formatDay(dayOf(email.updatedAt))}.
          </strong>{' '}
          Opportunities may have changed since. Write again brings it up to date, and loses any
          edits.
        </P>
      )}
      {send.isError && (
        <P role="alert" className="text-error">
          {wasRefused(send.error) ? send.error.message : UNCLEAR_SEND}
        </P>
      )}
      <div className="mb-5 flex flex-wrap gap-2">
        {!email.sentAt && !isLeads && (
          <Button
            disabled={!recipients}
            onClick={() => setAsking({ to: 'send', email, recipients })}
          >
            Send
          </Button>
        )}
        {isLeads && <Button onClick={() => copy(copyEmail)}>Copy email</Button>}
        {email.discordText !== null && (
          <Button
            variant="secondary"
            onClick={() => copy(() => navigator.clipboard.writeText(email.discordText!))}
          >
            Copy for Discord
          </Button>
        )}
        {!email.sentAt && (
          <>
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button variant="ghost" onClick={() => setAsking({ to: 'rewrite', email, recipients })}>
              Write again
            </Button>
          </>
        )}
      </div>
      <P className="text-sm text-text-light">Subject</P>
      <H2>{email.subject}</H2>
      <div ref={preview}>
        <Markdown text={email.body} />
      </div>
      {email.discordText !== null && (
        <>
          <H2 className="mt-6">For Discord</H2>
          <pre className="m-0 rounded-lg bg-accent p-3 text-sm whitespace-pre-wrap wrap-break-word">
            {email.discordText}
          </pre>
        </>
      )}
      <ConfirmDialog
        isOpen={asking?.to === 'rewrite'}
        title="Write it again?"
        body="It is written again from the opportunities as they are now. Any edits are lost."
        confirmLabel="Write again"
        busy={rewrite.isPending}
        onConfirm={() => rewrite.mutate(seen(asking!.email))}
        onClose={() => setAsking(null)}
      />
      <ConfirmDialog
        isOpen={asking?.to === 'send'}
        title="Send this email?"
        body={`It goes to ${asking?.recipients?.to}. Replies go to ${asking?.recipients?.replyTo}. It can be sent only once.`}
        confirmLabel="Send"
        busy={send.isPending}
        onConfirm={() => send.mutate({ ...seen(asking!.email), ...asking!.recipients! })}
        onClose={() => setAsking(null)}
      />
    </>
  )
}

/** The week's two emails about opportunities, for whoever runs them to check before they go out. */
export default function OpportunityEmailsPage() {
  const { user, loading } = useRequireOpportunityManager()
  const [kind, setKind] = useState<Email['kind']>('LEADS')
  const { data, isError, refetch } = useQuery({
    ...orpc.opportunityEmails.current.queryOptions(),
    enabled: !!user,
  })
  if (loading || !user || (!data && !isError)) return <PageLoading />
  return (
    <main className="container py-5 pb-15">
      <Link href={lastOpportunityList()} className="mb-4 block text-sm text-primary-text underline">
        ← All opportunities
      </Link>
      <H1>Weekly emails</H1>
      {!data ? (
        <LoadFailed what="the weekly emails" onRetry={refetch} />
      ) : (
        <>
          <P className="text-text-light">
            For the week of {formatDay(dayOf(data.emails[0].week))}. Written by rules each Monday.
          </P>
          <Tabs
            role="tablist"
            tabs={[
              { key: 'LEADS', label: "Chapters' leads" },
              { key: 'GLOBAL', label: 'PauseAI Global' },
            ]}
            activeTab={kind}
            onChange={setKind}
          />
          <div className={`${SECTION_CARD} overflow-hidden wrap-break-word`}>
            {/* Both stay, so that looking at one keeps what is being typed in the other. */}
            {data.emails.map((email) => (
              <div key={email.kind} hidden={email.kind !== kind}>
                <EmailPanel email={email} recipients={data.recipients} />
              </div>
            ))}
          </div>
        </>
      )}
    </main>
  )
}
