'use client'

import { useState } from 'react'
import Button from '@/components/Button'
import FilterDropdown from '@/components/FilterDropdown'
import FormLabel from '@/components/FormLabel'
import Toggle from '@/components/Toggle'
import { P } from '@/components/Text'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import Textarea from '@/components/ui/Textarea'
import Checkbox from '@/components/Checkbox'
import type {
  AccessPoint,
  OpportunityImportance,
  OpportunityLevel,
  OpportunityType,
} from '@/generated/prisma/enums'
import { useCountries } from '@/lib/hooks/countries'
import { LONGER_FIELDS } from '@/lib/input-limits'
import {
  ACCESS_POINT_LABELS,
  IMPORTANCE_LABELS,
  LEVEL_LABELS,
  TYPE_LABELS,
} from '@/lib/opportunity-labels'
import { SECTION_CARD } from '@/lib/ui-classes'

/** An opportunity as the form holds it: an empty string is a blank. */
export type OpportunityValues = {
  title: string
  summary: string
  suggestedAction: string
  guide: string
  sourceUrl: string
  type: OpportunityType
  importance: OpportunityImportance
  level: OpportunityLevel
  allChapters: boolean
  countries: string[]
  actionDeadline: string
  eventStart: string
  eventEnd: string
  outcomeNote: string
  accessPoints: AccessPoint[]
  sharedDraftPlanned: boolean
  sharedDraftUrl: string
  noGuideNeeded: boolean
}

export const EMPTY_OPPORTUNITY: OpportunityValues = {
  title: '',
  summary: '',
  suggestedAction: '',
  guide: '',
  sourceUrl: '',
  type: 'CONSULTATION',
  importance: 'MEDIUM',
  level: 'COUNTRY',
  allChapters: false,
  countries: [],
  actionDeadline: '',
  eventStart: '',
  eventEnd: '',
  outcomeNote: '',
  accessPoints: [],
  sharedDraftPlanned: false,
  sharedDraftUrl: '',
  noGuideNeeded: false,
}

/** The values to send: a blank date is no date. */
const toInput = (v: OpportunityValues) => ({
  ...v,
  actionDeadline: v.actionDeadline || null,
  eventStart: v.eventStart || null,
  eventEnd: v.eventEnd || null,
})

/** The fields of `input` that differ from `opened`. */
const changedFields = <T extends object>(input: T, opened: T) =>
  Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(opened[key as keyof T]),
    ),
  ) as Partial<T>

const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ))

function Field({
  id,
  label,
  required,
  hint,
  children,
}: {
  id: string
  label: string
  required?: boolean
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div>
      <FormLabel htmlFor={id} required={required}>
        {label}
      </FormLabel>
      {children}
      {hint && <P className="mt-1 mb-0 text-sm text-text-light">{hint}</P>}
    </div>
  )
}

export default function OpportunityForm({
  initial,
  submitLabel,
  cancelHref,
  withOutcome = false,
  busy,
  onSubmit,
}: {
  initial: OpportunityValues
  submitLabel: string
  cancelHref: string
  withOutcome?: boolean
  busy: boolean
  /** `changed` holds only the fields this person changed, so saving it undoes nobody else's edit. */
  onSubmit: (
    input: ReturnType<typeof toInput>,
    changed: Partial<ReturnType<typeof toInput>>,
  ) => void
}) {
  // Kept from when the form opened: `initial` follows the server when it is fetched again.
  const [opened] = useState(initial)
  const [values, setValues] = useState(initial)
  const { countries, label } = useCountries()
  const set = (change: Partial<OpportunityValues>) => setValues((v) => ({ ...v, ...change }))
  /** The props of a field that holds one of the text values. */
  const bind = (
    key: {
      [K in keyof OpportunityValues]: OpportunityValues[K] extends string ? K : never
    }[keyof OpportunityValues],
  ) => ({
    id: `opportunity-${key}`,
    value: values[key],
    onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value }),
  })

  return (
    <form
      className={`${SECTION_CARD} flex flex-col gap-5`}
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit(toInput(values), changedFields(toInput(values), toInput(opened)))
      }}
    >
      <Field id="opportunity-title" label="Title" required>
        <Input {...bind('title')} required maxLength={200} />
      </Field>
      <Field
        id="opportunity-summary"
        label="What it is and why it matters"
        required
        hint="The list shows the first few lines."
      >
        <Textarea {...bind('summary')} required maxLength={LONGER_FIELDS.summary} />
      </Field>
      <Field id="opportunity-suggestedAction" label="What to do next">
        <Textarea {...bind('suggestedAction')} className="min-h-20" maxLength={2000} />
      </Field>
      <Field
        id="opportunity-guide"
        label="Step-by-step guide"
        hint="Markdown works here: headings, lists, checklists, tables and links."
      >
        <Textarea {...bind('guide')} rows={10} maxLength={LONGER_FIELDS.guide} />
      </Field>
      <Toggle
        checked={values.noGuideNeeded}
        onChange={(e) => set({ noGuideNeeded: e.target.checked })}
      >
        Needs no guide
      </Toggle>
      <Toggle
        checked={values.sharedDraftPlanned}
        onChange={(e) => set({ sharedDraftPlanned: e.target.checked })}
      >
        PauseAI is writing a draft for chapters to share
      </Toggle>
      <Field id="opportunity-sharedDraftUrl" label="Link to the shared draft">
        <Input {...bind('sharedDraftUrl')} type="url" placeholder="https://" maxLength={2000} />
      </Field>
      <Field id="opportunity-sourceUrl" label="Source link">
        <Input {...bind('sourceUrl')} type="url" placeholder="https://" maxLength={2000} />
      </Field>
      <div className="grid gap-5 sm:grid-cols-3">
        <Field id="opportunity-type" label="Type">
          <Select {...bind('type')}>{options(TYPE_LABELS)}</Select>
        </Field>
        <Field id="opportunity-importance" label="Importance">
          <Select {...bind('importance')}>{options(IMPORTANCE_LABELS)}</Select>
        </Field>
        <Field id="opportunity-level" label="Best handled at">
          <Select {...bind('level')}>{options(LEVEL_LABELS)}</Select>
        </Field>
      </div>
      <div>
        <FilterDropdown
          id="opportunity-countries"
          label="Countries"
          ariaLabel="Add a country"
          placeholderLabel="Add a country…"
          value=""
          searchable
          options={countries
            .filter((c) => !values.countries.includes(c.code))
            .map((c) => ({ value: c.code, label: c.name }))}
          onChange={(code) => set({ countries: [...values.countries, code] })}
        />
        {values.countries.length > 0 && (
          <ul aria-label="Countries chosen" className="mt-2 flex list-none flex-wrap gap-2 p-0">
            {values.countries.map((code) => (
              <li
                key={code}
                className="inline-flex items-center gap-1 rounded-full bg-chip py-1 pr-1 pl-3 text-sm text-chip-text"
              >
                {label(code)}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  icon
                  aria-label={`Remove ${label(code)}`}
                  onClick={() => set({ countries: values.countries.filter((c) => c !== code) })}
                >
                  ×
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Toggle checked={values.allChapters} onChange={(e) => set({ allChapters: e.target.checked })}>
        For all chapters
      </Toggle>
      <details>
        <summary className="cursor-pointer font-medium">
          Ways in{values.accessPoints.length > 0 && ` (${values.accessPoints.length} chosen)`}
        </summary>
        <fieldset className="mt-3 grid gap-2 sm:grid-cols-2">
          <legend className="sr-only">Ways in</legend>
          {(Object.keys(ACCESS_POINT_LABELS) as AccessPoint[]).map((point) => (
            <Checkbox
              key={point}
              checked={values.accessPoints.includes(point)}
              onChange={(e) =>
                set({
                  accessPoints: e.target.checked
                    ? [...values.accessPoints, point].sort()
                    : values.accessPoints.filter((p) => p !== point),
                })
              }
            >
              {ACCESS_POINT_LABELS[point]}
            </Checkbox>
          ))}
        </fieldset>
      </details>
      <div className="grid gap-5 sm:grid-cols-3">
        <Field id="opportunity-actionDeadline" label="Act by">
          <Input {...bind('actionDeadline')} type="date" />
        </Field>
        <Field id="opportunity-eventStart" label="Event starts">
          <Input {...bind('eventStart')} type="date" />
        </Field>
        <Field id="opportunity-eventEnd" label="Event ends">
          <Input {...bind('eventEnd')} type="date" min={values.eventStart || undefined} />
        </Field>
      </div>
      {withOutcome && (
        <Field id="opportunity-outcomeNote" label="What came of it">
          <Textarea {...bind('outcomeNote')} className="min-h-20" maxLength={2000} />
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {submitLabel}
        </Button>
        <Button href={cancelHref} variant="secondary">
          Cancel
        </Button>
      </div>
    </form>
  )
}
