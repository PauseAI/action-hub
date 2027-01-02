import { Hr, Text } from '@react-email/components'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { EmailLayout } from './components/Layout'

/** A weekly email about opportunities, as someone checked it. Images are left out, as on the page. */
export function OpportunityEmail({ body }: { body: string }) {
  return (
    <EmailLayout width={640}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} disallowedElements={['img']}>
        {body}
      </ReactMarkdown>
      <Hr style={{ marginTop: 32, borderColor: '#e2e8f0' }} />
      <Text style={{ fontSize: 13, color: '#718096' }}>
        Sent from Action Hub, PauseAI&apos;s volunteer platform. Reply to this email to reach us.
      </Text>
    </EmailLayout>
  )
}
