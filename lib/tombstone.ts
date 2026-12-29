import type { Prisma } from '@/generated/prisma/client'

/**
 * What a volunteer row becomes when its person is gone, by their own deletion or an application
 * anonymised after rejection: kept so the rows that point at it stay valid, holding nothing about
 * them. Callers add `deletedAt`.
 */
export const TOMBSTONE = {
  name: '[Deleted User]',
  email: null,
  bio: null,
  discordHandle: null,
  signalNumber: null,
  whatsappNumber: null,
  contactPreference: null,
  contactNotes: null,
  location: null,
  otherSkills: null,
  timeZone: null,
  applicationMessage: null,
  applicationAdminNotes: null,
  applicationApplicantNotes: null,
  suspensionReason: null,
  authToken: null,
  passwordHash: null,
} as const satisfies Prisma.VolunteerUpdateInput
