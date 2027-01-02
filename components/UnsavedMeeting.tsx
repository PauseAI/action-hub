import Button from '@/components/Button'
import { P } from '@/components/Text'
import { SECTION_CARD } from '@/lib/ui-classes'

/** Offers back what someone had typed when its page went away. */
export default function UnsavedMeeting({
  what = 'this meeting',
  onResume,
  onDiscard,
}: {
  what?: string
  onResume: () => void
  onDiscard: () => void
}) {
  return (
    <section aria-label="Unsaved changes" className={`${SECTION_CARD} mb-4`}>
      <P>You have changes to {what} that were never saved.</P>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onResume}>Carry on writing</Button>
        <Button variant="secondary" onClick={onDiscard}>
          Discard them
        </Button>
      </div>
    </section>
  )
}
