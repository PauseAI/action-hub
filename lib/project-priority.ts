/** A project's priority (its `urgency` column), set by its reviewers. */
export const PRIORITIES = ['low', 'medium', 'high'] as const

/** What a project has until its reviewers set a priority. */
export const DEFAULT_PRIORITY = 'medium'

export const PRIORITY_OPTIONS: { value: (typeof PRIORITIES)[number]; label: string }[] = [
  { value: 'low', label: 'Low - Nice to have' },
  { value: 'medium', label: 'Medium - Should do soon' },
  { value: 'high', label: 'High - Urgent / time-sensitive' },
]
