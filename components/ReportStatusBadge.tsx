import { Badge, type BadgeVariant } from '@/components/Badge'
import { reportStatusLabel, type ReportStatus } from '@/lib/chapter-forms'

const VARIANTS: Record<ReportStatus['state'], BadgeVariant> = {
  not_expected: 'neutral',
  not_started: 'neutral',
  draft: 'info',
  submitted: 'success',
}

/** Where a quarterly report stands. Red is one still owed; one sent late is done all the same. */
export default function ReportStatusBadge({ status }: { status: ReportStatus }) {
  const owed = status.late && status.state !== 'submitted'
  return (
    <Badge variant={owed ? 'danger' : VARIANTS[status.state]}>{reportStatusLabel(status)}</Badge>
  )
}
