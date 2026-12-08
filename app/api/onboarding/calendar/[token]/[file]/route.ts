import { calendarFeed, type CalendarFeedKind } from '@/lib/onboarding-server'

const FILES: Record<string, CalendarFeedKind> = { 'mine.ics': 'mine', 'all.ics': 'all' }

/** A member's subscribed calendar (lib/onboarding-ics.ts); the token in the path is its key. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string; file: string }> },
) {
  const { token, file } = await params
  const kind = Object.hasOwn(FILES, file) ? FILES[file] : null
  const body = kind && token.length <= 100 ? await calendarFeed(token, kind) : null
  if (body === null) return new Response('Not found', { status: 404 })
  return new Response(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${file}"`,
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}
