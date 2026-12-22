import { Heading, Text } from '@react-email/components'
import { EmailLayout } from './components/Layout'
import { EmailFooter } from './components/Footer'

export type TestEmailProps = {
  name: string
  appUrl: string
}

export function TestEmail({ name, appUrl }: TestEmailProps) {
  return (
    <EmailLayout>
      <Heading as="h2">Test email</Heading>
      <Text>{`Hi ${name},`}</Text>
      <Text>
        You asked Action Hub to send you this from its email previews page. If you can read it,
        email sending works.
      </Text>
      <EmailFooter appUrl={appUrl} />
    </EmailLayout>
  )
}
