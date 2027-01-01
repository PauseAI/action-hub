'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import { Badge } from '@/components/Badge'
import Button from '@/components/Button'
import { H3 } from '@/components/Heading'
import OpportunityAnswer, { type answersFor } from '@/components/OpportunityAnswer'
import { P } from '@/components/Text'
import {
  dateLines,
  DOING_STATUSES,
  outcomeLine,
  placesOf,
  soonLabel,
  todayUtc,
} from '@/lib/opportunities'
import { LABEL_BADGES, TYPE_LABELS } from '@/lib/opportunity-labels'

type Opportunity = InferRouterOutputs<AppRouter>['opportunities']['list'][number]

/** "Ghana, Kenya and 3 more": names as a column has room for. */
const shortList = (names: string[]) =>
  names.length > 3
    ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
    : names.join(', ')

function whoLine(o: Opportunity): string {
  if (o.past) return outcomeLine(o.responses)
  const names = (statuses: readonly string[]) =>
    shortList(o.responses.filter((r) => statuses.includes(r.status)).map((r) => r.chapterName))
  const [doing, done] = [names(DOING_STATUSES), names(['DONE'])]
  return (
    [doing && `Doing: ${doing}`, done && `Done: ${done}`].filter(Boolean).join('. ') || 'Nobody yet'
  )
}

/** An opportunity as one line of a long list, with the rest and the answers behind a click. */
export default function OpportunityRow({
  opportunity: o,
  answerers,
}: {
  opportunity: Opportunity
  answerers: ReturnType<typeof answersFor>
}) {
  const [open, setOpen] = useState(false)
  const badge = LABEL_BADGES[o.label]
  const soon = soonLabel(o, todayUtc())
  // The date that counts: the event's once the deadline no longer does.
  const next = o.keyDate === o.actionDeadline ? o : { ...o, actionDeadline: null }
  return (
    <li className="border-0 border-b border-solid border-brand-border py-3 wrap-break-word last:border-b-0">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 text-sm lg:grid-cols-[minmax(0,1fr)_9rem_9rem_10rem_auto]">
        <div className="min-w-0">
          <H3 className="m-0 text-base">
            <Link href={`/opportunities/${o.id}`} className="underline">
              {o.title}
            </Link>
          </H3>
          <div className="mt-1 flex flex-wrap gap-2 empty:hidden">
            {o.past && <Badge>Past</Badge>}
            {!o.past && badge && <Badge variant={badge.variant}>{badge.text}</Badge>}
            {!o.confirmedAt && <Badge variant="info">Waiting to be confirmed</Badge>}
            {o.isNew && <Badge variant="success">New</Badge>}
          </div>
        </div>
        <div className="col-span-2 row-start-2 flex flex-wrap gap-x-4 gap-y-1 text-text-light lg:contents">
          <span>{shortList(placesOf(o))}</span>
          <span>
            {o.keyDate ? dateLines(next)[0] : 'No date'}
            {soon && (
              <strong className="ml-2 font-semibold text-brand-text lg:ml-0 lg:block">
                {soon}
              </strong>
            )}
          </span>
          <span>{whoLine(o)}</span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={open}
          aria-label={`${open ? 'Less' : 'More'} about ${o.title}`}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Less' : 'More'}
        </Button>
      </div>
      {open && (
        <div className="mt-3">
          <P className="text-sm text-text-light">
            {[TYPE_LABELS[o.type], ...dateLines(o), placesOf(o).join(', ')].join(' · ')}
          </P>
          <P className="whitespace-pre-line">{o.summary}</P>
          {o.suggestedAction && <P>What to do next: {o.suggestedAction}</P>}
          <div className="flex flex-col gap-2">
            {answerers.map((a) => (
              <OpportunityAnswer key={a.name} opportunity={o} {...a} />
            ))}
          </div>
        </div>
      )}
    </li>
  )
}
