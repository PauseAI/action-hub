'use client'

import type { ReactNode } from 'react'
import Checkbox from '@/components/Checkbox'
import FormLabel from '@/components/FormLabel'
import { P } from '@/components/Text'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import {
  REPORT_NUMBER_MAX,
  bulletsOf,
  type NumberQuestion,
  type TextQuestion,
} from '@/lib/chapter-forms'

/** Answers as the fields hold them: text, with bullets one per line and '' for blank. */
export type FieldValues = Record<string, string>

const Hint = ({ id, children }: { id: string; children: ReactNode }) => (
  <P id={id} className="text-text-light text-sm mb-1.5">
    {children}
  </P>
)

/** One written question: a text box, or a line for each bullet. */
export function TextField({
  question: { key, label, hint, max, bullets },
  value,
  onChange,
}: {
  question: TextQuestion
  value: string
  onChange: (value: string) => void
}) {
  const hintId = `${key}-hint`
  if (bullets) {
    const lines = Array.from({ length: bullets }, (_, i) => value.split('\n')[i] ?? '')
    return (
      <fieldset aria-describedby={hintId} className="border-0 p-0 m-0 mb-5">
        <legend className="font-medium mb-1.5 text-brand-text">{label}</legend>
        <Hint id={hintId}>{hint}</Hint>
        <div className="grid gap-2">
          {lines.map((line, i) => (
            <Input
              key={i}
              aria-label={`${label}, bullet ${i + 1}`}
              maxLength={max}
              value={line}
              onChange={(e) => onChange(lines.with(i, e.target.value).join('\n'))}
            />
          ))}
        </div>
      </fieldset>
    )
  }
  return (
    <div className="mb-5">
      <FormLabel htmlFor={key}>{label}</FormLabel>
      <Hint id={hintId}>{hint}</Hint>
      <Textarea
        id={key}
        aria-describedby={hintId}
        maxLength={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <P className="text-text-light text-xs text-right m-0">
        {value.length} of {max} characters
      </P>
    </div>
  )
}

/** One number, with what counts towards it and whether it is an estimate. */
export function NumberField({
  question: { key, label, definition },
  value,
  onChange,
  estimated,
  onEstimated,
}: {
  question: NumberQuestion
  value: string
  onChange: (value: string) => void
  estimated: boolean
  onEstimated: (estimated: boolean) => void
}) {
  return (
    <div className="flex flex-col">
      <FormLabel htmlFor={key}>{label}</FormLabel>
      <Hint id={`${key}-hint`}>{definition}</Hint>
      <div className="flex items-center gap-4 mt-auto">
        <Input
          id={key}
          type="number"
          inputMode="numeric"
          min={0}
          max={REPORT_NUMBER_MAX}
          step={1}
          className="w-32"
          aria-describedby={`${key}-hint`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        <Checkbox
          aria-label={`${label} is an estimate`}
          checked={estimated}
          onChange={(e) => onEstimated(e.target.checked)}
        >
          Estimate
        </Checkbox>
      </div>
    </div>
  )
}

/** A written answer to someone who may read it but not change it. */
export function TextAnswer({
  question: { label, bullets },
  value,
}: {
  question: TextQuestion
  value: string | null
}) {
  return (
    <div className="mb-5">
      <dt className="font-medium">{label}</dt>
      <dd className="m-0 whitespace-pre-line wrap-break-word">
        {!value ? (
          <span className="text-text-light">Not answered</span>
        ) : bullets ? (
          <ul className="m-0 pl-5 list-disc">
            {bulletsOf(value).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        ) : (
          value
        )}
      </dd>
    </div>
  )
}
