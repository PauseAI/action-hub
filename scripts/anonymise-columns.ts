/**
 * How the anonymiser treats every text column in the database. A column holding anything a
 * person typed, or anything that identifies or authenticates one, must not survive into an
 * anonymised copy. scripts/anonymise-columns.test.ts fails when a column is missing from this
 * map, so adding a text column to the schema means deciding here what it is.
 *
 * - keep: project content, reference data and enum-like values; nothing personal.
 * - redact: free text about or by a person; replaced with a marker where not null.
 * - null: emptied.
 * - token: a secret or a hash of an identifier; replaced with a random value.
 * - custom: replaced with plausible fake data by bespoke code in anonymise-db.ts.
 * - rows-deleted: every row of the table is deleted.
 */
export type Treatment = 'keep' | 'redact' | 'null' | 'token' | 'custom' | 'rows-deleted'

export const REDACTED = '[redacted]'

export const COLUMN_TREATMENT: Record<string, Record<string, Treatment>> = {
  // A merge's conflicts hold both accounts' profile values.
  account_merges: { conflicts: 'rows-deleted' },
  account_merge_requests: { token: 'rows-deleted' },
  staff_merge_requests: { kept_token: 'rows-deleted', merged_token: 'rows-deleted' },
  admin_invites: { email: 'custom', invite_token: 'token' },
  team_invites: { email: 'custom' },
  admin_notes: { content: 'redact', category: 'keep' },
  api_tokens: { name: 'rows-deleted', token_hash: 'rows-deleted' },
  anonymised_emails: { email_hash: 'token' },
  email_suppressions: { email_hash: 'token', detail: 'keep' },
  // `bulk`, `essential`, either with `:refused`, or `to:` and a recipient's keyed hash.
  email_send_counts: { bucket: 'token' },
  sns_messages: { message_id: 'keep' },
  bug_report_comments: { content: 'redact' },
  calls: { title: 'redact', body: 'redact' },
  call_responses: { message: 'redact' },
  // Ids and enum values only; never free text.
  chapter_audit_events: { details: 'keep' },
  chapter_transfer_requests: { to_country: 'keep', reason: 'redact', decision_note: 'redact' },
  bug_reports: {
    reporter_email: 'null',
    title: 'redact',
    description: 'redact',
    page_url: 'null',
    category: 'keep',
    severity: 'keep',
    status: 'keep',
    resolution_notes: 'redact',
  },
  contact_messages: { subject: 'redact', message: 'redact' },
  contact_requests: { message: 'redact' },
  claude_connections: {
    code_hash: 'rows-deleted',
    code_challenge: 'rows-deleted',
    access_token_hash: 'rows-deleted',
    refresh_token_hash: 'rows-deleted',
    family_hash: 'rows-deleted',
    spent_refresh_hash: 'rows-deleted',
    renewal_salt: 'rows-deleted',
  },
  coordinators: { remit: 'keep' },
  // Attendees and notes name people, guests included.
  meetings: { title: 'redact', place: 'null', attendees: 'redact', notes: 'redact' },
  onboarding_members: {
    luma_email: 'null',
    pending_luma_email: 'null',
    luma_email_token: 'null',
    calendar_token: 'null',
  },
  onboarding_slots: { name: 'keep', time: 'keep' },
  onboarding_calls: {
    name: 'keep',
    action_token: 'token',
    luma_event_id: 'keep',
    luma_url: 'keep',
    luma_host_email: 'null',
  },
  onboarding_settings: {
    meet_link: 'null',
    luma_title: 'keep',
    luma_description: 'keep',
    luma_cover_url: 'keep',
  },
  countries: { code: 'keep', name: 'keep' },
  cron_job_runs: { job_name: 'keep', triggered_by: 'keep', status: 'keep', summary: 'null' },
  deletion_requests: { volunteer_email: 'null', status: 'keep' },
  finish_by_reminders: { stage: 'keep' },
  // Chapter staff may put their own contact details in the text or link.
  first_steps: { title: 'keep', body: 'redact', url: 'redact', country: 'keep' },
  digest_runs: { type: 'keep' },
  email_verification_tokens: { token: 'rows-deleted' },
  experimental_journalists: {
    first_name: 'custom',
    last_name: 'custom',
    email: 'custom',
    organisation: 'custom',
    category: 'keep',
    medium: 'keep',
    website: 'null',
    interests: 'redact',
    notes: 'redact',
  },
  country_profiles: {
    country_code: 'keep',
    search_languages: 'keep',
    skip: 'redact',
    targets: 'redact',
    priorities: 'redact',
  },
  experimental_outreach_login_tokens: { token_hash: 'rows-deleted' },
  experimental_outreach_participants: { email: 'custom' },
  experimental_outreach_sessions: { token_hash: 'rows-deleted' },
  local_group_suggestions: { name: 'keep', country: 'keep', admin_notes: 'redact' },
  local_groups: { name: 'keep', country: 'keep' },
  national_chapters: { country: 'keep', name: 'keep' },
  notifications: { type: 'keep', title: 'redact', body: 'null', link: 'keep' },
  notification_preferences: { type: 'keep' },
  // `anonymise` blanks the title, summary, next step and source link of a chapter's suggestion.
  opportunities: {
    title: 'keep',
    summary: 'keep',
    suggested_action: 'keep',
    guide: 'keep',
    source_url: 'keep',
    outcome_note: 'redact',
    external_ref: 'keep',
    shared_draft_url: 'null',
  },
  opportunity_countries: { country_code: 'keep' },
  // Quotes what chapters suggested, which is blanked above.
  opportunity_emails: { subject: 'redact', body: 'redact', discord_text: 'redact' },
  opportunity_responses: { note: 'redact', link: 'null' },
  password_reset_tokens: { token: 'token' },
  platform_settings: { opportunity_email_to: 'null', opportunity_email_reply_to: 'null' },
  // Real people's faces.
  profile_pictures: { public_id: 'rows-deleted' },
  project_review_requests: { message: 'redact' },
  rejected_applications: { email_hash: 'token', admin_notes: 'redact', applicant_notes: 'redact' },
  schema_migrations: { filename: 'keep' },
  sessions: { token_hash: 'rows-deleted' },
  skill_categories: { name: 'keep', description: 'keep' },
  skill_endorsements: { notes: 'redact' },
  skills: { name: 'keep', description: 'keep' },
  team_join_requests: { message: 'redact' },
  team_suggestions: { name: 'keep', description: 'keep', admin_notes: 'redact' },
  teams: {
    name: 'keep',
    description: 'keep',
    luma_url: 'keep',
    doc_url: 'keep',
    meeting_template: 'null',
  },
  templates: {
    title: 'keep',
    description: 'keep',
    structure: 'keep',
    source_country: 'keep',
    source_local_group: 'keep',
  },
  volunteer_skills: { proficiency_level: 'keep' },
  volunteers: {
    name: 'custom',
    email: 'custom',
    time_zone: 'keep',
    bio: 'custom',
    discord_handle: 'custom',
    signal_number: 'custom',
    whatsapp_number: 'custom',
    contact_preference: 'keep',
    contact_notes: 'custom',
    location: 'custom',
    other_skills: 'custom',
    auth_token: 'null',
    password_hash: 'custom',
    country: 'keep',
    email_digest: 'keep',
    application_message: 'redact',
    application_admin_notes: 'redact',
    suspension_reason: 'redact',
    application_applicant_notes: 'redact',
  },
  work_item_comments: { content: 'redact', call_url: 'null' },
  // before/after can hold submission notes and replan reasons, and jsonb takes no marker.
  work_item_events: { kind: 'keep', before: 'rows-deleted', after: 'rows-deleted' },
  work_item_interests: { interest_type: 'keep', message: 'redact', response_message: 'redact' },
  work_items: {
    type: 'keep',
    status: 'keep',
    title: 'keep',
    description: 'keep',
    review_notes: 'redact',
    review_rating: 'keep',
    submission_note: 'redact',
    submission_url: 'redact',
    submission_prompt: 'keep',
    changes_requested_note: 'redact',
    project_type: 'keep',
    urgency: 'keep',
    estimated_duration: 'keep',
    collaboration_link: 'keep',
    // Where an in-person project meets: a town, like a local group's name.
    city: 'keep',
    outcome: 'keep',
    outcome_notes: 'redact',
  },
}
