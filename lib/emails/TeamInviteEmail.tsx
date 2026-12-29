import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout } from './components/Layout'
import { EmailButton } from './components/EmailButton'
import { EmailFooter } from './components/Footer'
import { TEAM_INVITE_DAYS } from '../team-access'

export type TeamInviteEmailProps = {
  signupUrl: string
  /** Set for an address that already has an account: where to sign in. */
  loginUrl?: string | null
  invitedBy: string
  teamName: string
  projectTitle: string | null
  appUrl: string
}

/** A team's leader or deputy invites someone to sign up, or sign in, and join the team. */
export function TeamInviteEmail({
  signupUrl,
  loginUrl = null,
  invitedBy,
  teamName,
  projectTitle,
  appUrl,
}: TeamInviteEmailProps) {
  const action = loginUrl
    ? { label: 'Sign in', url: loginUrl }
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
        {loginUrl ? (
          <>
            This address already has an Action Hub account. Sign in with it first (reset your
            password if you need to). If it asks you to confirm your address, open the confirmation
            link in the same browser you signed in with; then accept the invite from your Inbox.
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
