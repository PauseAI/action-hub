import Button from '@/components/Button'
import { P } from '@/components/Text'

/** In place of something that could not be fetched, so it never reads as there being nothing. */
export default function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="py-6">
      <P>Could not load {what}. Check your connection and try again.</P>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
