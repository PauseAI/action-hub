import { TextAnswer } from '@/components/ChapterFormFields'
import { H2 } from '@/components/Heading'
import { PLAN_SECTIONS, type PlanAnswers } from '@/lib/chapter-forms'
import { SECTION_CARD } from '@/lib/ui-classes'

/** One version of a chapter's plan, to read. */
export default function PlanAnswersView({ plan }: { plan: PlanAnswers }) {
  return PLAN_SECTIONS.map((section) => (
    <section key={section.title} className={`card ${SECTION_CARD} mb-5`}>
      <H2 className="mt-0">{section.title}</H2>
      <dl className="m-0">
        {section.questions.map((q) => (
          <TextAnswer key={q.key} question={q} value={plan[q.key]} />
        ))}
      </dl>
    </section>
  ))
}
