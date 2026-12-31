import { Badge } from '@/components/Badge'
import {
  dateLines,
  soonLabel,
  todayUtc,
  type OpportunityLabel,
  type Ruled,
} from '@/lib/opportunities'
import { LABEL_BADGES, TYPE_LABELS } from '@/lib/opportunity-labels'

/** The line under an opportunity's title: how much it matters now, its dates, type and places. */
export default function OpportunityFacts({
  opportunity: o,
}: {
  opportunity: Omit<Ruled, 'countries'> & {
    label: OpportunityLabel
    past: boolean
    isNew: boolean
    confirmedAt: Date | null
    countries: { name: string }[]
  }
}) {
  const soon = soonLabel(o, todayUtc())
  const badge = LABEL_BADGES[o.label]
  const places = [...(o.allChapters ? ['All chapters'] : []), ...o.countries.map((c) => c.name)]
  if (places.length === 0) places.push('PauseAI Global')
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-light">
      {o.past ? <Badge>Past</Badge> : badge && <Badge variant={badge.variant}>{badge.text}</Badge>}
      {!o.confirmedAt && <Badge variant="info">Waiting to be confirmed</Badge>}
      {o.isNew && <Badge variant="success">New</Badge>}
      {soon && <strong className="font-semibold text-brand-text">{soon}</strong>}
      {dateLines(o).map((line) => (
        <span key={line}>{line}</span>
      ))}
      <span>{TYPE_LABELS[o.type]}</span>
      <span>{places.join(', ')}</span>
    </div>
  )
}
