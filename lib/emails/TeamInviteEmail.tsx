import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout } from './components/Layout'
import { EmailButton } from './components/EmailButton'
import { EmailFooter } from './components/Footer'
import { TEAM_INVITE_DAYS } from '../team-access'

export type TeamInviteEmailProps = {
  signupUrl: string
  /** Set for an address whose account is not yet confirmed: the link to confirm it. */
  confirmUrl?: string | null
  invitedBy: string
  teamName: string
  projectTitle: string | null
  appUrl: string
}

/** A team's leader or deputy invites someone to sign up, or confirm their account, and join. */
export function TeamInviteEmail({
  signupUrl,
  confirmUrl = null,
  invitedBy,
  teamName,
  projectTitle,
  appUrl,
}: TeamInviteEmailProps) {
  const action = confirmUrl
    ? { label: 'Confirm your address', url: confirmUrl }
    : { label: 'Sign up', url: signupUrl }
  return (
    <EmailLayout>
      <Heading as="h2">Join {teamName} on Action Hub</Heading>
      <Text>Hi there,</Text>
      <Text>
        <strong>{invitedBy}</strong> helps run the PauseAI team <strong>{teamName}</strong> and has
        invited you to join it
        {projectTitle ? (
          <>
            {' '}
            and work on <strong>{projectTitle}</strong>
          </>
        ) : null}{' '}
        on Action Hub, where PauseAI volunteers find projects and tasks.
      </Text>
      <Section style={{ textAlign: 'center', margin: '32px 0' }}>
        <EmailButton href={action.url}>{action.label}</EmailButton>
      </Section>
      <Text>
        {confirmUrl ? (
          <>
            This address already has an account that has not been confirmed. Confirm it with the
            button above, within a day, and you&apos;ll be in the team straight away.
          </>
        ) : (
          <>
            Sign up with this address and confirm it from the email we send you, and you&apos;ll be
            in the team straight away.
          </>
        )}{' '}
        The invite lasts {TEAM_INVITE_DAYS} days.
      </Text>
      <EmailFooter appUrl={appUrl} buttons={[action]} />
    </EmailLayout>
  )
}
