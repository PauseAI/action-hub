import Checkbox from '@/components/Checkbox'
import type { AccessPoint } from '@/generated/prisma/enums'
import { ACCESS_POINT_LABELS } from '@/lib/opportunity-labels'

/** Chooses ways in, folded away as there are many. */
export default function AccessPointPicker({
  chosen,
  onChange,
}: {
  chosen: AccessPoint[]
  onChange: (chosen: AccessPoint[]) => void
}) {
  return (
    <details>
      <summary className="cursor-pointer font-medium">
        Ways in{chosen.length > 0 && ` (${chosen.length} chosen)`}
      </summary>
      <fieldset className="mt-3 grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">Ways in</legend>
        {(Object.keys(ACCESS_POINT_LABELS) as AccessPoint[]).map((point) => (
          <Checkbox
            key={point}
            checked={chosen.includes(point)}
            onChange={(e) =>
              onChange(
                e.target.checked ? [...chosen, point].sort() : chosen.filter((p) => p !== point),
              )
            }
          >
            {ACCESS_POINT_LABELS[point]}
          </Checkbox>
        ))}
      </fieldset>
    </details>
  )
}
