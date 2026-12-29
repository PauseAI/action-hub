import { describe, it, expect } from 'vitest'
import { inviteOriginLabel } from './team-access'

describe('inviteOriginLabel', () => {
  const invite = { team: { name: 'Comms' }, invitedBy: { name: 'Lee' } }
  it('names the invite that approved someone, or one waiting for them', () => {
    expect(inviteOriginLabel({ approvedViaInvite: invite, waitingInvite: invite })).toBe(
      'Invited by Lee (Comms)',
    )
    expect(inviteOriginLabel({ approvedViaInvite: null, waitingInvite: invite })).toBe(
      'Invited to Comms by Lee',
    )
    expect(inviteOriginLabel({ approvedViaInvite: null })).toBeNull()
  })
})
