import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Admin · Unconfirmed emails' }

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
