'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import Checkbox from '@/components/Checkbox'
import FormLabel from '@/components/FormLabel'
import { H2, H3 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import { DueChip } from '@/components/StatusBadges'
import { P } from '@/components/Text'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { fromDateInputValue, toDateInputValue } from '@/lib/format-date'
import { meetingHref } from '@/lib/meetings'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type List = InferRouterOutputs<AppRouter>['actionPoints']['list']
type Point = List['points'][number]
type People = List['people']

/** What every change to a point shares: the lists refetched, and a toast if it failed. */
function useChange() {
  const showToast = useToast()
  const queryClient = useQueryClient()
  return {
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.actionPoints.key() })
      void queryClient.invalidateQueries({ queryKey: orpc.my.projectTasks.key() })
    },
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
  }
}

function PointForm({
  id,
  point,
  people,
  busy,
  submitLabel,
  onSubmit,
  children,
}: {
  id: string
  point?: Point
  people: People
  busy: boolean
  submitLabel: string
  /** `clear` empties the form, for another. */
  onSubmit: (
    fields: { title: string; assigneeId: number | null; deadline: Date | null },
    clear: () => void,
  ) => void
  children?: React.ReactNode
}) {
  const [title, setTitle] = useState(point?.title ?? '')
  const [owner, setOwner] = useState(String(point?.assignee?.id ?? ''))
  const [due, setDue] = useState(toDateInputValue(point?.deadline))
  const gone = point?.assignee && !people.some((p) => p.id === point.assignee!.id)
  return (
    <form
      aria-label={point ? `Change ${point.title}` : 'Add an action point'}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit(
          { title, assigneeId: owner ? Number(owner) : null, deadline: fromDateInputValue(due) },
          () => {
            setTitle('')
            setOwner('')
            setDue('')
          },
        )
      }}
    >
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <div>
          <FormLabel htmlFor={`${id}-title`}>What needs doing</FormLabel>
          <Input
            id={`${id}-title`}
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="min-w-48 flex-1">
            <FormLabel htmlFor={`${id}-owner`}>Owner</FormLabel>
            <Select id={`${id}-owner`} value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">No owner yet</option>
              {gone && (
                <option value={point.assignee!.id}>{point.assignee!.name} (not in the team)</option>
              )}
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="min-w-48 flex-1">
            <FormLabel htmlFor={`${id}-due`}>By when</FormLabel>
            <Input
              id={`${id}-due`}
              type="date"
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </div>
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {submitLabel}
        </Button>
        {children}
      </div>
    </form>
  )
}

function PointRow({
  point,
  people,
  from,
}: {
  point: Point
  people: People
  /** Names the meeting it came from, in a list of several meetings'. */
  from?: boolean
}) {
  const change = useChange()
  /** The point as it was when editing began, so a teammate's change since is not undone. */
  const [editing, setEditing] = useState<Point | null>(null)
  const update = useMutation({ ...orpc.actionPoints.update.mutationOptions(), ...change })
  const remove = useMutation({ ...orpc.actionPoints.remove.mutationOptions(), ...change })
  const busy = update.isPending || remove.isPending
  if (editing) {
    return (
      <li>
        <PointForm
          id={`point-${point.id}`}
          point={editing}
          people={people}
          busy={busy}
          submitLabel="Save action point"
          onSubmit={({ title, assigneeId, deadline }) =>
            update.mutate(
              {
                id: point.id,
                ...(title !== editing.title ? { title } : {}),
                ...(assigneeId !== (editing.assignee?.id ?? null) ? { assigneeId } : {}),
                ...(deadline?.getTime() !== editing.deadline?.getTime() ? { deadline } : {}),
              },
              { onSuccess: () => setEditing(null) },
            )
          }
        >
          <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(null)}>
            Close
          </Button>
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={busy}
            onClick={() => remove.mutate({ id: point.id })}
          >
            Delete action point
          </Button>
        </PointForm>
      </li>
    )
  }
  return (
    <li className="flex items-start justify-between gap-3">
      <div className="min-w-0 wrap-break-word">
        <Checkbox
          checked={point.done}
          disabled={busy}
          onChange={(e) => update.mutate({ id: point.id, done: e.target.checked })}
        >
          <span className={point.done ? 'text-text-light line-through' : ''}>{point.title}</span>
        </Checkbox>
        <div className="flex flex-wrap gap-x-3 pl-7 text-sm text-text-light">
          <span>{point.assignee?.name ?? 'No owner yet'}</span>
          {point.done ? (
            <span>Done</span>
          ) : (
            <DueChip
              deadline={point.deadline}
              done={false}
              viewer={{ isAssignee: false, canReview: false }}
            />
          )}
          {from && (
            <Link className="text-primary-text underline" href={meetingHref(point.meeting)}>
              {point.meeting.title}
            </Link>
          )}
        </div>
      </div>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Change ${point.title}`}
        onClick={() => setEditing(point)}
      >
        Change
      </Button>
    </li>
  )
}

const LIST = 'm-0 mb-5 flex list-none flex-col gap-3 p-0'

/** A meeting's action points, to add to and tick off, with those still open from before it. */
export default function ActionPoints({ meetingId }: { meetingId: number }) {
  const change = useChange()
  const { data, isError, refetch } = useQuery(
    orpc.actionPoints.list.queryOptions({ input: { meetingId } }),
  )
  const add = useMutation({ ...orpc.actionPoints.add.mutationOptions(), ...change })
  return (
    <section aria-labelledby="action-points" className={`${SECTION_CARD} mt-4`}>
      <H2 id="action-points">Action points</H2>
      {data ? (
        <>
          {data.points.length > 0 && (
            <ul aria-labelledby="action-points" className={LIST}>
              {data.points.map((p) => (
                <PointRow key={p.id} point={p} people={data.people} />
              ))}
            </ul>
          )}
          <PointForm
            id="new-point"
            people={data.people}
            busy={add.isPending}
            submitLabel="Add action point"
            onSubmit={(fields, clear) => add.mutate({ meetingId, ...fields }, { onSuccess: clear })}
          />
          {data.stillOpen.length > 0 && (
            <>
              <H3 id="still-open" className="mt-6">
                Still open from earlier meetings
              </H3>
              <ul aria-labelledby="still-open" className={LIST}>
                {data.stillOpen.map((p) => (
                  <PointRow key={p.id} point={p} people={data.people} from />
                ))}
              </ul>
            </>
          )}
        </>
      ) : isError ? (
        <LoadFailed what="the action points" onRetry={refetch} />
      ) : (
        <P className="text-text-light">Loading…</P>
      )}
    </section>
  )
}

/** What is still open as of a meeting, its own included, to read while setting up the next. */
export function OpenActionPoints({ meetingId }: { meetingId: number }) {
  const { data } = useQuery(orpc.actionPoints.list.queryOptions({ input: { meetingId } }))
  const open = data ? [...data.points.filter((p) => !p.done), ...data.stillOpen] : []
  if (open.length === 0) return null
  return (
    <section aria-labelledby="still-open" className={`${SECTION_CARD} mt-4`}>
      <H2 id="still-open">Still open</H2>
      <P className="text-text-light">
        Until they are done, these are listed on every later meeting.
      </P>
      <ul aria-labelledby="still-open" className="m-0 flex list-disc flex-col gap-1 pl-6">
        {open.map((p) => (
          <li key={p.id} className="wrap-break-word">
            {p.title}{' '}
            <span className="text-sm text-text-light">· {p.assignee?.name ?? 'No owner yet'}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
