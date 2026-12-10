'use client'

import { useState } from 'react'
import { badgeColorClasses, type BadgeVariant } from '@/components/Badge'
import Button from '@/components/Button'
import { H3 } from '@/components/Heading'
import { formatCallTime } from '@/lib/onboarding'

export type CalendarCall = {
  id: number
  name: string
  startsAt: Date
  host: { id: number; name: string } | null
  confirmed: boolean
  coverRequested: boolean
  cancelled: boolean
}

/** What a call's badge, or its entry on the calendar, says and how it is coloured. */
export function callState(call: CalendarCall): {
  label: string
  variant: BadgeVariant
  outline: boolean
} {
  if (call.cancelled) return { label: 'Cancelled', variant: 'neutral', outline: false }
  if (!call.host) return { label: 'Needs a host', variant: 'attention', outline: false }
  if (call.coverRequested) return { label: 'Cover needed', variant: 'attention', outline: true }
  if (call.confirmed) return { label: 'Confirmed', variant: 'success', outline: false }
  return { label: 'Not confirmed yet', variant: 'info', outline: true }
}

const LEGEND: CalendarCall[] = [
  { cancelled: false, host: null, coverRequested: false, confirmed: false },
  { cancelled: false, host: { id: 0, name: '' }, coverRequested: false, confirmed: false },
  { cancelled: false, host: { id: 0, name: '' }, coverRequested: false, confirmed: true },
  { cancelled: false, host: { id: 0, name: '' }, coverRequested: true, confirmed: false },
  { cancelled: true, host: null, coverRequested: false, confirmed: false },
].map((state, id) => ({ ...state, id, name: '', startsAt: new Date(0) }))

const DAY_MS = 24 * 60 * 60 * 1000
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
/** How many months on from this one the calendar goes; calls are made four weeks ahead. */
const MONTHS_AHEAD = 2

const dayKey = (at: Date) => at.toISOString().slice(0, 10)

/** The UTC days shown for `month` (months since 1970), whole weeks from Monday. */
function monthDays(month: number): Date[] {
  const first = new Date(Date.UTC(1970, month, 1))
  const start = first.getTime() - ((first.getUTCDay() + 6) % 7) * DAY_MS
  const last = new Date(Date.UTC(1970, month + 1, 0))
  const end = last.getTime() + ((7 - last.getUTCDay()) % 7) * DAY_MS
  return Array.from({ length: (end - start) / DAY_MS + 1 }, (_, i) => new Date(start + i * DAY_MS))
}

const monthOf = (at: Date) => (at.getUTCFullYear() - 1970) * 12 + at.getUTCMonth()

const monthTitle = (month: number) =>
  new Date(Date.UTC(1970, month, 1)).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const dayTitle = (day: Date) =>
  day.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })

const timeOf = (at: Date) => at.toISOString().slice(11, 16)

/**
 * The time a call added on `day` starts at, as a `datetime-local` value in UTC: `time`, or on a
 * day where `time` has passed, the next hour; empty when that hour falls on another day.
 */
export function addCallAt(day: Date, time: string, now: Date): string {
  const date = dayKey(day)
  const at = `${date}T${time}`
  if (new Date(`${at}:00Z`) > now) return at
  const hour = 60 * 60 * 1000
  const next = new Date(Math.ceil(now.getTime() / hour) * hour)
  return dayKey(next) === date ? next.toISOString().slice(0, 16) : ''
}

/**
 * The calls as a month in UTC, as the regular calls are set. Each opens with `onOpen`; with
 * `onAdd`, each day from today has a button that adds a call on it, filling an empty day.
 */
export default function CallCalendar({
  calls,
  me,
  now,
  onOpen,
  onAdd,
}: {
  calls: CalendarCall[]
  me: number
  now: Date
  onOpen: (call: CalendarCall) => void
  onAdd?: (day: Date) => void
}) {
  const thisMonth = monthOf(now)
  const [month, setMonth] = useState(thisMonth)
  const today = dayKey(now)
  const byDay = new Map<string, CalendarCall[]>()
  for (const call of calls) {
    const key = dayKey(call.startsAt)
    byDay.set(key, [...(byDay.get(key) ?? []), call])
  }
  const days = monthDays(month)
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7))
  const title = monthTitle(month)

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <Button
          size="sm"
          variant="ghost"
          aria-label="Previous month"
          disabled={month <= thisMonth}
          onClick={() => setMonth((m) => m - 1)}
        >
          ‹
        </Button>
        <H3 className="m-0" aria-live="polite">
          {title} <span className="text-text-light text-sm font-normal">(UTC)</span>
        </H3>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Next month"
          disabled={month >= thisMonth + MONTHS_AHEAD}
          onClick={() => setMonth((m) => m + 1)}
        >
          ›
        </Button>
      </div>
      <table aria-label={`Calls in ${title}`} className="w-full table-fixed border-collapse">
        <thead>
          <tr>
            {WEEKDAYS.map((d) => (
              <th key={d} scope="col" className="text-xs font-medium text-text-light pb-1">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={dayKey(week[0])}>
              {week.map((day) => {
                const key = dayKey(day)
                const inMonth = monthOf(day) === month
                const dayCalls = byDay.get(key) ?? []
                return (
                  <td
                    key={key}
                    className={`align-top border border-brand-border p-0.5 sm:p-1 h-20 sm:h-28 ${
                      inMonth ? '' : 'bg-brand-bg'
                    }`}
                  >
                    <div className="flex flex-col h-full gap-0.5">
                      <span
                        className={`text-xs px-0.5 ${
                          key === today
                            ? 'font-bold text-primary-text'
                            : inMonth
                              ? 'text-brand-text'
                              : 'text-text-light'
                        }`}
                      >
                        {day.getUTCDate()}
                      </span>
                      {dayCalls.map((call) => {
                        const state = callState(call)
                        const host = call.host
                          ? call.host.id === me
                            ? 'You'
                            : call.host.name
                          : null
                        return (
                          <button
                            key={call.id}
                            type="button"
                            aria-label={`${call.name}, ${formatCallTime(call.startsAt)}: ${state.label}${host ? `, ${host}` : ''}`}
                            onClick={() => onOpen(call)}
                            className={`w-full text-left text-[11px] leading-tight rounded border-2 px-0.5 sm:px-1 py-0.5 cursor-pointer truncate ${badgeColorClasses(
                              state.variant,
                              state.outline,
                            )} ${call.cancelled ? 'line-through' : ''}`}
                          >
                            <span className="font-semibold">{timeOf(call.startsAt)}</span>
                            <span className="hidden sm:inline"> {host ?? 'No host'}</span>
                          </button>
                        )
                      })}
                      {onAdd && key >= today && (
                        <button
                          type="button"
                          aria-label={`Add a call on ${dayTitle(day)}`}
                          onClick={() => onAdd(day)}
                          className="flex-1 min-h-5 w-full rounded text-left text-xs px-0.5 text-text-light sm:text-transparent cursor-pointer hover:bg-brand-bg hover:text-text-light focus-visible:bg-brand-bg focus-visible:text-text-light"
                        >
                          <span aria-hidden="true">+</span>
                        </button>
                      )}
                    </div>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <ul aria-label="Key" className="list-none p-0 mt-3 mb-6 flex flex-wrap gap-2 text-xs">
        {LEGEND.map((call) => {
          const state = callState(call)
          return (
            <li
              key={call.id}
              className={`rounded border-2 px-1.5 py-0.5 ${badgeColorClasses(state.variant, state.outline)} ${
                call.cancelled ? 'line-through' : ''
              }`}
            >
              {state.label}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
