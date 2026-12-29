'use client'

import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import { useAuth } from '@/lib/auth-context'
import { NO_ACCESS_NOTICE_URL } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { asDataUrl } from '@/lib/read-file'
import { SECTION_CARD } from '@/lib/ui-classes'
import {
  COVER_TYPES,
  DEFAULT_LUMA_COVER_PREVIEW,
  DEFAULT_LUMA_DESCRIPTION,
  MAX_COVER_BYTES,
  DEFAULT_LUMA_TITLE,
  SEARCH_MAX,
  SEARCH_MIN,
  describeSlot,
  formatCallTime,
} from '@/lib/onboarding'
import { Badge } from '@/components/Badge'
import Button from '@/components/Button'
import EmptyState from '@/components/EmptyState'
import FormLabel from '@/components/FormLabel'
import PageLoading from '@/components/PageLoading'
import PersonSelect, { type PersonSelectProps } from '@/components/PersonSelect'
import Tabs from '@/components/Tabs'
import Input from '@/components/ui/Input'
import Modal from '@/components/ui/Modal'
import Select from '@/components/ui/Select'
import Textarea from '@/components/ui/Textarea'
import { H1, H2, H3 } from '@/components/Heading'
import { P } from '@/components/Text'
import CallCalendar, { addCallAt, callState } from './CallCalendar'

type Overview = InferRouterOutputs<AppRouter>['onboarding']['overview']
type Call = Overview['calls'][number]

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong')

/** "2026-12-02T14:00", read as UTC, as a `datetime-local` input gives it. */
const fromUtcInput = (value: string) => new Date(`${value}:00Z`)
const toUtcInput = (at: Date) => at.toISOString().slice(0, 16)

const localTime = (at: Date) =>
  at.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** Every mutation here toasts its message and refreshes the page's queries. */
function useAction<I>(
  options: UseMutationOptions<{ message: string }, unknown, I> & { onDone?: () => void },
) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const { onDone, ...mutation } = options
  return useMutation({
    ...mutation,
    onSuccess: (data) => {
      showToast(data.message, 'success')
      onDone?.()
      void queryClient.invalidateQueries({ queryKey: orpc.onboarding.key() })
    },
    onError: (err) => showToast(errorText(err), 'error'),
  })
}

function CallStatus({ call }: { call: Call }) {
  const { label, variant, outline } = callState({ ...call, startsAt: new Date(call.startsAt) })
  return (
    <Badge variant={variant} outline={outline}>
      {label}
    </Badge>
  )
}

function ChangeTime({ call, onDone }: { call: Call; onDone: () => void }) {
  const [value, setValue] = useState(toUtcInput(new Date(call.startsAt)))
  const setTime = useAction({ ...orpc.onboarding.setTime.mutationOptions(), onDone })
  const id = `time-${call.id}`
  return (
    <form
      className="flex flex-wrap items-end gap-2 mt-3"
      onSubmit={(e) => {
        e.preventDefault()
        setTime.mutate({ callId: call.id, startsAt: fromUtcInput(value) })
      }}
    >
      <div>
        <FormLabel htmlFor={id}>New time (UTC)</FormLabel>
        <Input
          id={id}
          type="datetime-local"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
      <Button type="submit" size="sm" disabled={!value || setTime.isPending}>
        Save time
      </Button>
    </form>
  )
}

/** One call and what the viewer can do with it; `bare` drops the card, as inside a dialog. */
function CallCard({
  call,
  overview,
  bare = false,
}: {
  call: Call
  overview: Overview
  bare?: boolean
}) {
  const [changingTime, setChangingTime] = useState(false)
  const [swapWith, setSwapWith] = useState('')
  const take = useAction(orpc.onboarding.take.mutationOptions())
  const confirm = useAction(orpc.onboarding.confirm.mutationOptions())
  const cover = useAction(orpc.onboarding.requestCover.mutationOptions())
  const cancel = useAction(orpc.onboarding.cancel.mutationOptions())
  const assign = useAction(orpc.onboarding.assign.mutationOptions())
  const swap = useAction({
    ...orpc.onboarding.swap.mutationOptions(),
    onDone: () => setSwapWith(''),
  })
  const startsAt = new Date(call.startsAt)
  const mine = call.host?.id === overview.me
  // A started call stays on the page for an hour, with nothing left to do on it.
  const open = !call.cancelled && !call.started
  const canTake = open && overview.role !== null && !mine && call.takeable
  const swappable = overview.calls.filter(
    (c) => !c.cancelled && !c.started && c.host && c.host.id !== overview.me,
  )
  const title = `${call.name}, ${formatCallTime(startsAt)}`

  return (
    <section
      aria-label={title}
      className={`${bare ? '' : `${SECTION_CARD} mb-3`} ${call.cancelled ? 'opacity-60' : ''}`}
    >
      <div className="flex flex-wrap justify-between items-start gap-2">
        <div>
          {!bare && <H3 className="m-0">{title}</H3>}
          <P className="text-text-light text-sm m-0">{localTime(startsAt)} your time</P>
        </div>
        <CallStatus call={call} />
      </div>
      <P className="mt-2 mb-0">
        {call.host ? (
          <>
            Host: <strong>{mine ? 'You' : call.host.name}</strong>
          </>
        ) : (
          'Nobody is hosting yet'
        )}
        {call.lumaGuests !== null && <> · {call.lumaGuests} registered</>}
        {call.lumaUrl && (
          <>
            {' · '}
            <a className="text-primary-text underline" href={call.lumaUrl}>
              Luma page
            </a>
          </>
        )}
      </P>
      {open && (
        <div className="flex flex-wrap gap-2 mt-3">
          {canTake && (
            <Button
              size="sm"
              disabled={take.isPending}
              onClick={() => take.mutate({ callId: call.id })}
            >
              I&apos;ll host
            </Button>
          )}
          {mine && !call.confirmed && (
            <Button
              size="sm"
              disabled={confirm.isPending}
              onClick={() => confirm.mutate({ callId: call.id })}
            >
              I&apos;m on
            </Button>
          )}
          {(mine || (overview.manages && call.host)) && !call.coverRequested && (
            <Button
              size="sm"
              variant="secondary"
              disabled={cover.isPending}
              onClick={() => cover.mutate({ callId: call.id })}
            >
              {mine ? 'I need cover' : 'Ask for cover'}
            </Button>
          )}
          {(mine || overview.manages) && (
            <Button size="sm" variant="ghost" onClick={() => setChangingTime((o) => !o)}>
              Change time
            </Button>
          )}
          {(overview.manages || (mine && call.hostMayCancel)) && (
            <Button
              size="sm"
              variant="warning"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate({ callId: call.id })}
            >
              Cancel call
            </Button>
          )}
        </div>
      )}
      {mine && open && swappable.length > 0 && (
        <form
          className="flex flex-wrap items-end gap-2 mt-3"
          onSubmit={(e) => {
            e.preventDefault()
            swap.mutate({ callId: call.id, withCallId: Number(swapWith) })
          }}
        >
          <div>
            <FormLabel htmlFor={`swap-${call.id}`}>Swap with</FormLabel>
            <Select
              id={`swap-${call.id}`}
              value={swapWith}
              onChange={(e) => setSwapWith(e.target.value)}
            >
              <option value="">Pick a call</option>
              {swappable.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatCallTime(new Date(c.startsAt))} ({c.host!.name})
                </option>
              ))}
            </Select>
          </div>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!swapWith || swap.isPending}
          >
            Swap
          </Button>
        </form>
      )}
      {overview.manages && open && (
        <div className="mt-3 max-w-xs">
          <FormLabel htmlFor={`host-${call.id}`}>Host</FormLabel>
          <Select
            id={`host-${call.id}`}
            value={call.host?.id ?? ''}
            disabled={assign.isPending}
            onChange={(e) =>
              assign.mutate({
                callId: call.id,
                hostId: e.target.value ? Number(e.target.value) : null,
              })
            }
          >
            <option value="">Nobody</option>
            {overview.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      {changingTime && <ChangeTime call={call} onDone={() => setChangingTime(false)} />}
    </section>
  )
}

/** A one-off call's form; from the calendar it comes with a day's time filled in. */
function AddCall({ initialAt = '', onDone }: { initialAt?: string; onDone?: () => void }) {
  const [name, setName] = useState('Call B')
  const [at, setAt] = useState(initialAt)
  // The calendar's dialog holds a second copy of this form beside the page's own.
  const id = useId()
  const add = useAction({
    ...orpc.onboarding.add.mutationOptions(),
    onDone: () => {
      setAt('')
      onDone?.()
    },
  })
  return (
    <form
      aria-label="Add a call"
      className={`${onDone ? '' : SECTION_CARD} flex flex-wrap items-end gap-3`}
      onSubmit={(e) => {
        e.preventDefault()
        add.mutate({ name, startsAt: fromUtcInput(at) })
      }}
    >
      {!onDone && <H3 className="w-full m-0">Add a one-off call</H3>}
      <div>
        <FormLabel htmlFor={`${id}-name`}>Name</FormLabel>
        <Input
          id={`${id}-name`}
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div>
        <FormLabel htmlFor={`${id}-at`}>When (UTC)</FormLabel>
        <Input
          id={`${id}-at`}
          type="datetime-local"
          value={at}
          onChange={(e) => setAt(e.target.value)}
        />
      </div>
      <Button type="submit" size="sm" disabled={!name.trim() || !at || add.isPending}>
        Add call
      </Button>
    </form>
  )
}

type Slot = Overview['slots'][number]

/** One regular call's form: a new one when `slot` is undefined. */
function SlotForm({ slot, onDone }: { slot?: Slot; onDone?: () => void }) {
  const key = slot ? `slot-${slot.id}` : 'slot-new'
  const [name, setName] = useState(slot?.name ?? '')
  const [firstDay, setFirstDay] = useState(
    slot ? new Date(slot.firstDay).toISOString().slice(0, 10) : '',
  )
  const [everyWeeks, setEveryWeeks] = useState(String(slot?.everyWeeks ?? 2))
  const [time, setTime] = useState(slot?.time ?? '')
  const save = useAction({
    ...orpc.onboarding.saveSlot.mutationOptions(),
    onDone: () => {
      if (!slot) {
        setName('')
        setFirstDay('')
        setTime('')
      }
      onDone?.()
    },
  })
  return (
    <form
      aria-label={slot ? `Change ${slot.name}` : 'Add a regular call'}
      className={`${SECTION_CARD} flex flex-wrap items-end gap-3 mb-3`}
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({
          slotId: slot?.id,
          name,
          firstDay: new Date(`${firstDay}T00:00:00Z`),
          everyWeeks: Number(everyWeeks),
          time,
        })
      }}
    >
      <div>
        <FormLabel htmlFor={`${key}-name`}>Name</FormLabel>
        <Input
          id={`${key}-name`}
          value={name}
          maxLength={100}
          placeholder="Call A"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div>
        <FormLabel htmlFor={`${key}-first`}>First call</FormLabel>
        <Input
          id={`${key}-first`}
          type="date"
          value={firstDay}
          onChange={(e) => setFirstDay(e.target.value)}
        />
      </div>
      <div>
        <FormLabel htmlFor={`${key}-every`}>Repeats</FormLabel>
        <Select
          id={`${key}-every`}
          value={everyWeeks}
          onChange={(e) => setEveryWeeks(e.target.value)}
        >
          <option value="1">Every week</option>
          <option value="2">Every two weeks</option>
          <option value="3">Every three weeks</option>
          <option value="4">Every four weeks</option>
        </Select>
      </div>
      <div>
        <FormLabel htmlFor={`${key}-time`}>Time (UTC)</FormLabel>
        <Input
          id={`${key}-time`}
          type="time"
          value={time}
          onChange={(e) => setTime(e.target.value)}
        />
      </div>
      <Button
        type="submit"
        size="sm"
        disabled={!name.trim() || !firstDay || !time || save.isPending}
      >
        {slot ? 'Save' : 'Add regular call'}
      </Button>
    </form>
  )
}

function RegularCalls({ overview }: { overview: Overview }) {
  const [editing, setEditing] = useState<number | null>(null)
  const remove = useAction(orpc.onboarding.removeSlot.mutationOptions())
  return (
    <section aria-labelledby="regular-heading" className="mt-8">
      <H2 id="regular-heading">Regular calls</H2>
      <P className="text-text-light">
        Calls are made from these four weeks ahead and put on Luma. Changing one moves its coming
        calls that nobody hosts yet; a hosted call keeps its time.
      </P>
      {overview.slots.length === 0 && <EmptyState title="No regular calls yet" />}
      {overview.slots.map((s) =>
        editing === s.id ? (
          <SlotForm key={s.id} slot={s} onDone={() => setEditing(null)} />
        ) : (
          <div
            key={s.id}
            className={`${SECTION_CARD} mb-3 flex justify-between items-center gap-3`}
          >
            <div>
              <strong>{s.name}</strong>
              <P className="text-text-light text-sm m-0">
                {describeSlot({ ...s, firstDay: new Date(s.firstDay) })}
              </P>
            </div>
            <span className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Change ${s.name}`}
                onClick={() => setEditing(s.id)}
              >
                Change
              </Button>
              <Button
                size="sm"
                variant="warning"
                disabled={remove.isPending}
                aria-label={`Remove ${s.name}`}
                onClick={() => remove.mutate({ slotId: s.id })}
              >
                Remove
              </Button>
            </span>
          </div>
        ),
      )}
      <SlotForm />
    </section>
  )
}

const MAX_COVER_MB = MAX_COVER_BYTES / 1024 / 1024

/** The image at the top of every Luma event, uploaded to Luma as soon as it is chosen. */
function LumaCover({ overview }: { overview: Overview }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const showToast = useToast()
  const set = useAction(orpc.onboarding.setLumaCover.mutationOptions())
  const cover = overview.settings.lumaCoverUrl
  const onChosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > MAX_COVER_BYTES) {
      showToast(`Covers must be ${MAX_COVER_MB} MB or smaller`, 'error')
      return
    }
    const coverDataUrl = await asDataUrl(file).catch((err) => showToast(errorText(err), 'error'))
    if (coverDataUrl) set.mutate({ coverDataUrl })
  }
  return (
    <div className="mt-3">
      <P className="m-0 font-medium" id="luma-cover-label">
        Cover on Luma
      </P>
      <div className="mt-1 flex flex-wrap items-center gap-4">
        <Image
          src={cover ?? DEFAULT_LUMA_COVER_PREVIEW}
          alt={cover ? 'The cover uploaded for Luma' : 'The usual cover'}
          width={128}
          height={128}
          unoptimized
          className="h-32 w-32 rounded-md object-cover"
        />
        <div className="flex flex-col gap-2">
          {overview.lumaLive ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={set.isPending}
                  onClick={() => inputRef.current?.click()}
                >
                  {set.isPending ? 'Uploading…' : 'Upload a cover'}
                </Button>
                {cover && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={set.isPending}
                    onClick={() => set.mutate({ coverDataUrl: null })}
                  >
                    Use the usual cover
                  </Button>
                )}
              </div>
              <P className="m-0 text-sm text-text-light">
                JPEG or PNG, up to {MAX_COVER_MB} MB; square suits Luma best. Saved as soon as you
                choose it.
              </P>
            </>
          ) : (
            <P className="m-0 text-sm text-text-light">
              Covers are uploaded to Luma, which this copy of Action Hub doesn&apos;t talk to.
            </P>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={COVER_TYPES}
          aria-labelledby="luma-cover-label"
          className="hidden"
          onChange={onChosen}
        />
      </div>
    </div>
  )
}

function Settings({ overview }: { overview: Overview }) {
  const [meetLink, setMeetLink] = useState(overview.settings.meetLink ?? '')
  const [title, setTitle] = useState(overview.settings.lumaTitle ?? '')
  const [description, setDescription] = useState(overview.settings.lumaDescription ?? '')
  const save = useAction(orpc.onboarding.saveSettings.mutationOptions())
  return (
    <form
      aria-labelledby="settings-heading"
      className={`${SECTION_CARD} mt-8`}
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({
          meetLink: meetLink.trim() || null,
          lumaTitle: title.trim() || null,
          lumaDescription: description.trim() || null,
        })
      }}
    >
      <H2 id="settings-heading">Every call</H2>
      <FormLabel htmlFor="meet-link">Google Meet link</FormLabel>
      <Input
        id="meet-link"
        type="url"
        value={meetLink}
        placeholder="https://meet.google.com/…"
        onChange={(e) => setMeetLink(e.target.value)}
      />
      <FormLabel htmlFor="luma-title" className="mt-3">
        Title on Luma
      </FormLabel>
      <Input
        id="luma-title"
        value={title}
        maxLength={200}
        placeholder={DEFAULT_LUMA_TITLE}
        onChange={(e) => setTitle(e.target.value)}
      />
      <FormLabel htmlFor="luma-description" className="mt-3">
        Description on Luma
      </FormLabel>
      <Textarea
        id="luma-description"
        rows={5}
        value={description}
        maxLength={5000}
        placeholder={DEFAULT_LUMA_DESCRIPTION}
        onChange={(e) => setDescription(e.target.value)}
      />
      <LumaCover overview={overview} />
      <Button type="submit" size="sm" className="mt-3" disabled={save.isPending}>
        Save
      </Button>
    </form>
  )
}

/**
 * Their own Luma account's address, so Luma shows them, not a blank profile, as host. A new one
 * is used once someone follows the link emailed to it.
 */
function LumaEmail({ member }: { member: Overview['members'][number] }) {
  const [value, setValue] = useState(member.lumaEmail ?? '')
  const save = useAction(orpc.onboarding.setLumaEmail.mutationOptions())
  const id = `luma-email-${member.id}`
  return (
    <>
      <form
        aria-label={`${member.name}'s Luma email`}
        className="w-full flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate({ volunteerId: member.id, lumaEmail: value.trim() || null })
        }}
      >
        <div className="flex-1 min-w-60">
          <FormLabel htmlFor={id}>Luma email, if not their Action Hub one</FormLabel>
          <Input id={id} type="email" value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <Button type="submit" size="sm" variant="secondary" disabled={save.isPending}>
          Save
        </Button>
      </form>
      {member.pendingLumaEmail && (
        <P className="w-full text-sm text-text-light m-0">
          Waiting for {member.pendingLumaEmail} to be confirmed from the link emailed to it
        </P>
      )}
    </>
  )
}

/** One feed address, to copy or open in a calendar app. */
function FeedAddress({ label, url }: { label: string; url: string }) {
  const showToast = useToast()
  const webcal = url.replace(/^https?:/, 'webcal:')
  const id = `feed-${label.toLowerCase().replace(/\W+/g, '-')}`
  return (
    <div className="mt-3">
      <FormLabel htmlFor={id}>{label}</FormLabel>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          readOnly
          value={url}
          className="flex-1 min-w-60"
          onFocus={(e) => e.target.select()}
        />
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Copy ${label.toLowerCase()} address`}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url)
              showToast('Address copied', 'success')
            } catch {
              showToast('Copy failed: select the address and copy it', 'error')
            }
          }}
        >
          Copy
        </Button>
      </div>
      <P className="text-sm m-0 mt-1">
        <a
          className="text-primary-text underline"
          href={`https://calendar.google.com/calendar/render?${new URLSearchParams({ cid: webcal })}`}
          target="_blank"
          rel="noreferrer"
        >
          Add to Google Calendar
        </a>
        {' · '}
        <a className="text-primary-text underline" href={webcal}>
          Open in Apple Calendar or Outlook
        </a>
      </P>
    </div>
  )
}

/** A member's private calendar feed: their own calls, or every call, in their own calendar. */
function CalendarFeed({ overview }: { overview: Overview }) {
  const start = useAction(orpc.onboarding.startCalendarFeed.mutationOptions())
  const stop = useAction(orpc.onboarding.stopCalendarFeed.mutationOptions())
  const feed = overview.calendarFeed
  return (
    <section aria-labelledby="feed-heading" className={`${SECTION_CARD} mt-8`}>
      <H2 id="feed-heading">Calls in your own calendar</H2>
      <P className="text-text-light">
        When someone else puts you on a call, moves or cancels it, or takes it over, the email you
        get carries a calendar invite. For all your calls, subscribe your calendar to a private
        feed.
      </P>
      {feed ? (
        <>
          <FeedAddress label="Calls you host" url={feed.mine} />
          <FeedAddress label="Every team call" url={feed.all} />
          <P className="text-sm text-text-light mt-3">
            Google Calendar refreshes a subscribed calendar only every few hours, so a change here
            can take that long to show there. Apple Calendar and Outlook check more often.
          </P>
          <P className="text-sm text-text-light">
            Anyone with one of these addresses can see the calls in it, so keep them to yourself. If
            one gets out, make a new address and the old ones stop working.
          </P>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={start.isPending}
              onClick={() => start.mutate({})}
            >
              Make a new address
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={stop.isPending}
              onClick={() => stop.mutate({})}
            >
              Turn off the feed
            </Button>
          </div>
        </>
      ) : (
        <Button size="sm" disabled={start.isPending} onClick={() => start.mutate({})}>
          Get my calendar feed
        </Button>
      )}
    </section>
  )
}

type View = 'list' | 'calendar'
const VIEW_KEY = 'onboarding-view'

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'list'
  } catch {
    return 'list'
  }
}

/** The coming calls as a list, which suits a phone, or a month; the choice is remembered. */
function Calls({ overview }: { overview: Overview }) {
  // Only rendered once the overview has loaded, in the browser, so storage is there to read.
  const [view, setView] = useState<View>(savedView)
  const [openId, setOpenId] = useState<number | null>(null)
  const [addOn, setAddOn] = useState<Date | null>(null)
  const choose = (next: View) => {
    setView(next)
    try {
      localStorage.setItem(VIEW_KEY, next)
    } catch {
      // A private window keeps the choice for this visit only.
    }
  }
  const open = overview.calls.find((c) => c.id === openId)
  const defaultTime = overview.slots[0]?.time ?? '14:00'
  return (
    <>
      <Tabs<View>
        role="tablist"
        className="mb-4"
        tabs={[
          { key: 'list', label: 'List' },
          { key: 'calendar', label: 'Calendar' },
        ]}
        activeTab={view}
        onChange={choose}
      />
      {view === 'calendar' ? (
        <CallCalendar
          calls={overview.calls.map((c) => ({ ...c, startsAt: new Date(c.startsAt) }))}
          me={overview.me}
          now={new Date()}
          onOpen={(c) => setOpenId(c.id)}
          onAdd={overview.manages ? setAddOn : undefined}
        />
      ) : overview.calls.length === 0 ? (
        <EmptyState title="No calls coming up" />
      ) : (
        overview.calls.map((c) => <CallCard key={c.id} call={c} overview={overview} />)
      )}
      <Modal
        id="call-dialog"
        title={open ? `${open.name}, ${formatCallTime(new Date(open.startsAt))}` : ''}
        isOpen={open !== undefined}
        onClose={() => setOpenId(null)}
      >
        {open && <CallCard call={open} overview={overview} bare />}
      </Modal>
      <Modal
        id="add-call-dialog"
        title="Add a one-off call"
        isOpen={addOn !== null}
        onClose={() => setAddOn(null)}
      >
        {addOn && (
          <AddCall
            initialAt={addCallAt(addOn, defaultTime, new Date())}
            onDone={() => setAddOn(null)}
          />
        )}
      </Modal>
    </>
  )
}

const ROLE_LABEL = { LEAD: 'Lead', DEPUTY: 'Deputy', MEMBER: null } as const

/** Anyone who may join the team, from every chapter, once a name is typed (onboarding.people). */
function TeamPersonSelect({ notOnTeam, ...props }: PersonSelectProps & { notOnTeam?: boolean }) {
  const [search, setSearch] = useState('')
  const typed = search.trim()
  const { data = [], error } = useQuery({
    ...orpc.onboarding.people.queryOptions({ input: { search: typed, notOnTeam } }),
    enabled: typed.length >= SEARCH_MIN && typed.length <= SEARCH_MAX,
  })
  const found = data.map((p) => ({
    id: p.id,
    name: p.name,
    description: [p.chapter, p.country].filter(Boolean).join(' · ') || undefined,
  }))
  const note =
    typed.length > SEARCH_MAX
      ? `Search with at most ${SEARCH_MAX} characters`
      : typed.length > 0 && typed.length < SEARCH_MIN
        ? `Type at least ${SEARCH_MIN} letters of their name`
        : error
          ? errorText(error)
          : null
  return (
    <>
      <PersonSelect {...props} found={found} onSearch={setSearch} />
      {note && (
        <P role="status" className="text-sm text-text-light m-0 mt-1">
          {note}
        </P>
      )}
    </>
  )
}

function AddMember() {
  const [pick, setPick] = useState('')
  const add = useAction({
    ...orpc.onboarding.addMember.mutationOptions(),
    onDone: () => setPick(''),
  })
  return (
    <form
      aria-label="Add to the team"
      className={`${SECTION_CARD} flex flex-wrap items-end gap-3`}
      onSubmit={(e) => {
        e.preventDefault()
        add.mutate({ volunteerId: Number(pick) })
      }}
    >
      <div className="flex-1 min-w-60">
        <TeamPersonSelect
          id="member-pick"
          label="Add someone to the team"
          ariaLabel="Person to add to the team"
          placeholder="Search by name…"
          value={pick}
          onChange={setPick}
          notOnTeam
        />
      </div>
      <Button type="submit" size="sm" disabled={!pick || add.isPending}>
        Add to team
      </Button>
    </form>
  )
}

/** A global admin picks who leads; the old lead stays on the team. */
function TeamLead({ overview, lead }: { overview: Overview; lead?: Overview['members'][number] }) {
  const [pick, setPick] = useState(lead ? String(lead.id) : '')
  const setLead = useAction(orpc.onboarding.setLead.mutationOptions())
  return (
    <form
      aria-label="Team lead"
      className={`${SECTION_CARD} flex flex-wrap items-end gap-3 mt-3`}
      onSubmit={(e) => {
        e.preventDefault()
        setLead.mutate({ volunteerId: Number(pick) })
      }}
    >
      <div className="flex-1 min-w-60">
        <TeamPersonSelect
          id="lead-pick"
          label="Team lead"
          ariaLabel="Team lead"
          placeholder="Nobody leads yet"
          value={pick}
          onChange={setPick}
          pinned={[{ title: 'On the team', people: overview.members }]}
        />
        <P className="text-sm text-text-light m-0 mt-1">Only global admins can change this</P>
      </div>
      <Button
        type="submit"
        size="sm"
        disabled={!pick || pick === String(lead?.id) || setLead.isPending}
      >
        Make lead
      </Button>
    </form>
  )
}

function Team({ overview }: { overview: Overview }) {
  const remove = useAction(orpc.onboarding.removeMember.mutationOptions())
  const setRole = useAction(orpc.onboarding.setRole.mutationOptions())
  const lead = overview.members.find((m) => m.role === 'LEAD')
  return (
    <section aria-labelledby="team-heading" className="mt-8">
      <H2 id="team-heading">The team</H2>
      {overview.manages && (
        <P className="text-text-light text-sm">
          Deputy is a title only: a deputy runs their own calls, as every member does. Only the lead
          and global admins manage the team and the calls.
        </P>
      )}
      <ul className="list-none p-0">
        {overview.members.map((m) => (
          <li
            key={m.id}
            className={`${SECTION_CARD} mb-2 flex flex-wrap justify-between items-center gap-3`}
          >
            <span>
              <strong>{m.name}</strong>
              {ROLE_LABEL[m.role] && (
                <span className="text-text-light"> · {ROLE_LABEL[m.role]}</span>
              )}
            </span>
            {overview.manages &&
              m.id !== overview.me &&
              (m.role !== 'LEAD' || overview.isAdmin) && (
                <span className="flex gap-2">
                  {m.role !== 'LEAD' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={setRole.isPending}
                      onClick={() =>
                        setRole.mutate({
                          volunteerId: m.id,
                          role: m.role === 'DEPUTY' ? 'MEMBER' : 'DEPUTY',
                        })
                      }
                    >
                      {m.role === 'DEPUTY' ? 'Make member' : 'Make deputy'}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="warning"
                    disabled={remove.isPending}
                    aria-label={`Remove ${m.name} from the team`}
                    onClick={() => remove.mutate({ volunteerId: m.id })}
                  >
                    Remove
                  </Button>
                </span>
              )}
            {/* The lead gives anyone's Luma email; everyone else only their own. */}
            {(overview.manages || m.id === overview.me) && <LumaEmail member={m} />}
          </li>
        ))}
      </ul>
      {overview.manages && <AddMember />}
      {overview.isAdmin && <TeamLead key={lead?.id ?? 'none'} overview={overview} lead={lead} />}
    </section>
  )
}

export default function OnboardingPage() {
  const router = useRouter()
  const { user, loading } = useAuth()
  const allowed = Boolean(user && (user.onboardingRole || user.access.globalAdmin))
  useEffect(() => {
    if (!loading && !user) router.replace('/login')
    else if (!loading && !allowed) router.replace(NO_ACCESS_NOTICE_URL)
  }, [loading, user, allowed, router])
  const { data: overview } = useQuery({
    ...orpc.onboarding.overview.queryOptions(),
    enabled: allowed,
  })

  if (loading || !allowed || !overview) return <PageLoading />

  return (
    <main className="container py-5 pb-15">
      <H1>Global Onboarding</H1>
      <P className="text-text-light">
        Welcome calls for new volunteers. Take a call you can host; a few days before, you&apos;ll
        get an email asking if you&apos;re on. If you can&apos;t make it, ask for cover and the rest
        of the team is asked. Luma updates itself.
      </P>
      {overview.settings.meetLink && (
        <P>
          Every call is on{' '}
          <a className="text-primary-text underline" href={overview.settings.meetLink}>
            {overview.settings.meetLink}
          </a>
        </P>
      )}
      {!overview.lumaLive && (
        <P role="note" className="text-text-light text-sm">
          This copy of Action Hub doesn&apos;t talk to Luma, so calls here are not published.
        </P>
      )}
      <H2>Upcoming calls</H2>
      <Calls overview={overview} />
      {overview.manages && (
        <>
          <AddCall />
          <RegularCalls overview={overview} />
          <Settings overview={overview} />
        </>
      )}
      {overview.role && <CalendarFeed overview={overview} />}
      <Team overview={overview} />
    </main>
  )
}
