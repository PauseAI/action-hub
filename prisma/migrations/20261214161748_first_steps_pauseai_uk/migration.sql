-- PauseAI UK runs its own events and campaigns outside Action Hub, so the UK chapter's members
-- start there. Nothing is added where there is no UK chapter, or where it already has the link.
INSERT INTO "first_steps" ("title", "body", "url", "position", "national_chapter_id", "updated_at")
SELECT step.title, step.body, step.url, step.position, chapter.id, CURRENT_TIMESTAMP
FROM "national_chapters" chapter
CROSS JOIN (VALUES
  ('Find your local group in the PauseAI UK Luma calendar and attend an event',
   'PauseAI UK runs its events, and its local groups'' meetups, on Luma.',
   'https://luma.com/pauseai.uk', 0),
  ('Use the campaign tool to write to the Prime Minister',
   'PauseAI UK''s letter tool asks the Prime Minister for laws on the risks of frontier AI.',
   'https://pauseai.uk/campaigns/regulate-letter-pm', 1)
) AS step(title, body, url, position)
WHERE chapter.country = 'UK'
  AND NOT EXISTS (
    SELECT 1 FROM "first_steps" f WHERE f.national_chapter_id = chapter.id AND f.url = step.url
  );
