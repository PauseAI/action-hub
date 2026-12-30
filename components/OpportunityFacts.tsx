import { Badge } from '@/components/Badge'
import { dateLines, dueSoonLabel, todayUtc, type OpportunityDates } from '@/lib/opportunities'
import { TYPE_LABELS } from '@/lib/opportunity-labels'
import type { OpportunityImportance, OpportunityType } from '@/generated/prisma/enums'

/** The line under an opportunity's title: how soon, how important, its dates, type and places. */
export default function OpportunityFacts({
  opportunity: o,
}: {
  opportunity: OpportunityDates & {
    nextDate: string | null
    importance: OpportunityImportance
    type: OpportunityType
    allChapters: boolean
    countries: { name: string }[]
  }
}) {
  const soon = dueSoonLabel(o.nextDate, todayUtc())
  const places = [...(o.allChapters ? ['All chapters'] : []), ...o.countries.map((c) => c.name)]
  if (places.length === 0) places.push('PauseAI Global')
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-light">
      {soon && <Badge variant="attention">{soon}</Badge>}
      {o.importance === 'HIGH' && <Badge>High importance</Badge>}
      {dateLines(o).map((line) => (
        <span key={line}>{line}</span>
      ))}
      <span>{TYPE_LABELS[o.type]}</span>
      <span>{places.join(', ')}</span>
    </div>
  )
}
