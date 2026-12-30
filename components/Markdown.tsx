import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { H3, H4 } from '@/components/Heading'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'

// Headings start at h3, as the text sits under a page's own h1 and h2.
const COMPONENTS: Components = {
  h1: ({ children }) => <H3 className="mt-5">{children}</H3>,
  h2: ({ children }) => <H3 className="mt-5">{children}</H3>,
  h3: ({ children }) => <H4 className="mt-4">{children}</H4>,
  h4: ({ children }) => <H4 className="mt-4">{children}</H4>,
  h5: ({ children }) => <H4 className="mt-4">{children}</H4>,
  h6: ({ children }) => <H4 className="mt-4">{children}</H4>,
  p: ({ children }) => <P>{children}</P>,
  a: ({ href, children }) => (
    <TextLink href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </TextLink>
  ),
  ul: ({ children, className }) => (
    <ul
      className={`mb-3 ${className?.includes('contains-task-list') ? 'list-none pl-1' : 'list-disc pl-6'}`}
    >
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="mb-3 list-decimal pl-6">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="mb-1 [&>p]:mb-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="mb-3 border-l-4 border-brand-border pl-4">{children}</blockquote>
  ),
  pre: ({ children }) => (
    <pre className="mb-3 whitespace-pre-wrap rounded-lg bg-accent p-3 text-sm">{children}</pre>
  ),
  hr: () => <hr className="my-5 border-brand-border" />,
  table: ({ children }) => (
    <div className="mb-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="min-w-32 border border-brand-border bg-accent p-2 text-left align-top">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="min-w-32 border border-brand-border p-2 align-top">{children}</td>
  ),
}

/**
 * Text written in Markdown, with tables and checklists. Any HTML in it is
 * shown as typed, so that a blank such as "<your town>" is kept. Images are left out, so that
 * reading a page never fetches from a site its author named.
 */
export default function Markdown({ text }: { text: string }) {
  return (
    <div className="wrap-break-word">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={COMPONENTS}
        disallowedElements={['img']}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
