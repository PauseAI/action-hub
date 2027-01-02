'use client'

import { useEffect } from 'react'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import NamesField from '@/components/NamesField'
import { P } from '@/components/Text'
import { useLeaveGuard } from '@/components/LeaveGuard'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { dropDraft, keepDraft, type MeetingDraft } from '@/lib/meeting-draft'
import { MEETING_FIELDS, type MeetingField, type MeetingValues } from '@/lib/meetings'

const STAY = 'stay'

/** A meeting's fields. Its page holds what is typed, as another person's save can change it. */
export default function MeetingForm({
  values,
  onChange,
  people,
  unsaved,
  draftAs,
  keepsDraft = true,
  draftBase,
  busy,
  locked,
  onSave,
  onSaveAndStay,
  onCancel,
  children,
}: {
  values: MeetingValues
  onChange: (values: MeetingValues) => void
  /** Offered by name for who came. */
  people: { id: number; name: string }[]
  /** Whether leaving the page would lose something. */
  unsaved: boolean
  /** Where unsaved writing is kept, and what it started from (lib/meeting-draft.ts). */
  draftAs: string
  /** False once there is no meeting left to offer a draft on. */
  keepsDraft?: boolean
  draftBase?: MeetingDraft['base']
  busy: boolean
  /** Holds the fields still while a save that closes the form is under way. */
  locked: boolean
  onSave: () => void
  onSaveAndStay?: () => void
  onCancel: () => void
  /** Shown above the buttons, where whoever is saving will see it. */
  children?: React.ReactNode
}) {
  useEffect(() => {
    if (unsaved && keepsDraft) keepDraft(draftAs, { values, base: draftBase })
    else dropDraft(draftAs)
  }, [unsaved, keepsDraft, draftAs, values, draftBase])
  const guard = useLeaveGuard(unsaved, () => dropDraft(draftAs))

  const field = (name: MeetingField) => ({
    id: `meeting-${name}`,
    value: values[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange({ ...values, [name]: e.target.value }),
  })
  const label = (name: MeetingField, required = false) => (
    <FormLabel htmlFor={`meeting-${name}`} required={required}>
      {MEETING_FIELDS[name]}
    </FormLabel>
  )
  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          const { submitter } = e.nativeEvent as SubmitEvent
          if (submitter?.getAttribute('value') === STAY) onSaveAndStay?.()
          else onSave()
        }}
      >
        <fieldset disabled={locked} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <div>
            {label('title', true)}
            <Input {...field('title')} required maxLength={200} />
          </div>
          <div>
            {label('startsAt', true)}
            <Input {...field('startsAt')} type="datetime-local" required />
            <P className="mt-1 mb-0 text-sm text-text-light">In your own time zone.</P>
          </div>
          <div>
            {label('place')}
            <Input {...field('place')} maxLength={500} />
          </div>
          <div>
            {label('attendees')}
            <NamesField
              id="meeting-attendees"
              label={MEETING_FIELDS.attendees}
              value={values.attendees}
              onChange={(attendees) => onChange({ ...values, attendees })}
              people={people}
              maxLength={2000}
            />
          </div>
          <div>
            {label('notes')}
            <Textarea {...field('notes')} rows={18} maxLength={LONGER_FIELDS.meetingNotes} />
            <P className="mt-1 mb-0 text-sm text-text-light">
              Markdown works here: headings, lists, bold and links.
            </P>
          </div>
        </fieldset>
        {children}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            Save
          </Button>
          {onSaveAndStay && (
            <Button type="submit" variant="secondary" disabled={busy} value={STAY}>
              Save and keep writing
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => guard.leave(onCancel)}
          >
            Cancel
          </Button>
        </div>
      </form>
      {guard.dialog}
    </>
  )
}
