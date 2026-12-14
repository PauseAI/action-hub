import type { Metadata } from 'next'
import Link from 'next/link'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'
import { SECTION_CARD } from '@/lib/ui-classes'
import { SUPPORT_EMAIL } from '@/lib/support-email'

/** Change this whenever the wording below changes in substance. */
const LAST_UPDATED = '14 December 2026'

const SAFEGUARDING_EMAIL = 'safeguarding@pauseai.info'

export const metadata: Metadata = {
  title: 'Terms of service',
  description:
    'The terms for using Action Hub, the PauseAI volunteer platform run by Stichting PauseAI.',
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={`${SECTION_CARD} overflow-hidden wrap-break-word mb-6`}>
      <H2>{title}</H2>
      {children}
    </section>
  )
}

function External({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <TextLink href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </TextLink>
  )
}

/** A server component: the terms are the same for every reader, so they arrive as HTML. */
export default function TermsPage() {
  return (
    <main className="container py-5 pb-15">
      <div className="sm:max-w-[600px] mx-auto">
        <H1>Terms of service</H1>
        <P className="text-text-light mb-6">
          The rules for using Action Hub, in plain language. Last updated {LAST_UPDATED}.
        </P>

        <Section title="Who we are">
          <P className="text-text-light">
            Action Hub is the volunteer platform of PauseAI. It is run by Stichting PauseAI (PauseAI
            Global), a Dutch foundation (KVK number 92951031). &ldquo;We&rdquo; and &ldquo;us&rdquo;
            on this page mean Stichting PauseAI. By creating an account or using Action Hub you
            agree to these terms. How we handle your data is set out in our{' '}
            <TextLink href="/privacy">privacy policy</TextLink>.
          </P>
        </Section>

        <Section title="Your account">
          <ul className="list-disc text-text-light pl-5">
            <li>
              Action Hub is for people who want to volunteer with PauseAI. You apply to join, and
              PauseAI&apos;s organisers decide whether to accept your application.
            </li>
            <li>Give accurate details about yourself, with an email address that is yours.</li>
            <li>
              Keep your password to yourself. You are responsible for what is done with your
              account, so tell us at once if you think someone else has used it.
            </li>
            <li>One account per person.</li>
          </ul>
        </Section>

        <Section title="How to behave">
          <P className="text-text-light">
            Action Hub is a PauseAI space, so PauseAI&apos;s{' '}
            <External href="https://pauseai.info/code-of-conduct">Code of Conduct</External> applies
            here as it does everywhere else, and the{' '}
            <External href="https://pauseai.info/protesters-code-of-conduct">
              Protesters Code of Conduct
            </External>{' '}
            applies to the protests you organise or join through it. In short:
          </P>
          <ul className="list-disc text-text-light mb-4 pl-5">
            <li>Treat other volunteers with respect. No harassment, threats or abuse.</li>
            <li>
              PauseAI is a nonviolent movement. Never advocate, promote or propose violence, in
              Action Hub or anywhere else in PauseAI&apos;s name.
            </li>
            <li>
              Other volunteers&apos; contact details, and the plans and discussions you see here,
              are shared with you so you can volunteer together. Don&apos;t share them outside
              PauseAI or use them for anything else.
            </li>
            <li>
              Don&apos;t post anything unlawful, anything you don&apos;t have the right to share,
              spam or advertising.
            </li>
            <li>
              Don&apos;t try to get into parts of Action Hub or accounts you haven&apos;t been given
              access to, or disrupt it for others. If you find a security problem, tell us at{' '}
              <TextLink href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</TextLink>.
            </li>
          </ul>
          <P className="text-text-light">
            If someone breaks the Code of Conduct, report it to PauseAI&apos;s safeguarding contact
            at <TextLink href={`mailto:${SAFEGUARDING_EMAIL}`}>{SAFEGUARDING_EMAIL}</TextLink>.
          </P>
        </Section>

        <Section title="What you post">
          <P className="text-text-light">
            You keep ownership of what you post: your profile, projects, tasks, comments, messages
            and reports. You give us permission to store it and show it to the people Action Hub
            shows it to (for example, other volunteers on a project, or your chapter&apos;s
            organisers), so that the platform can do its job. You are responsible for what you post,
            and we may edit or remove anything that breaks these terms.
          </P>
          <P className="text-text-light">
            When you delete your account, your personal details are removed, but your contributions
            to shared projects stay so the project still makes sense, shown as coming from a deleted
            user. The <TextLink href="/privacy">privacy policy</TextLink> explains how.
          </P>
        </Section>

        <Section title="Volunteering">
          <P className="text-text-light">
            Volunteering through Action Hub is unpaid and entirely voluntary. It doesn&apos;t make
            you an employee, partner or agent of PauseAI, and you can&apos;t make commitments on
            PauseAI&apos;s behalf unless we have agreed that with you. If you have signed
            PauseAI&apos;s{' '}
            <External href="https://pauseai.info/volunteer-agreement">Volunteer Agreement</External>
            , it applies alongside these terms.
          </P>
        </Section>

        <Section title="Suspending and closing accounts">
          <P className="text-text-light">
            You can delete your account at any time in{' '}
            <TextLink href="/settings?tab=account">Settings</TextLink>.
          </P>
          <P className="text-text-light">
            If you break these terms or the Code of Conduct, we may warn you, remove what you
            posted, or suspend or close your account, depending on how serious it is. Where we can,
            we will tell you why. If you think we got it wrong, write to us at{' '}
            <TextLink href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</TextLink>.
          </P>
        </Section>

        <Section title="No guarantees">
          <P className="text-text-light">
            Action Hub is built and run largely by volunteers and is provided as it is. We work to
            keep it running and your data safe, but we can&apos;t promise it will always be
            available or free of mistakes, and we may change or stop parts of it.
          </P>
          <P className="text-text-light">
            As far as the law allows, we are not liable for indirect losses, or for what other
            volunteers do or post. Nothing in these terms limits liability that the law does not
            allow to be limited, such as for harm we cause deliberately or through gross negligence.
          </P>
        </Section>

        <Section title="Changes to these terms">
          <P className="text-text-light">
            We may update these terms as Action Hub changes. We will change the date at the top of
            this page when we do, and tell you in the app or by email if a change is significant. If
            you keep using Action Hub after a change, the new terms apply.
          </P>
        </Section>

        <Section title="Law">
          <P className="text-text-light">
            These terms are governed by Dutch law, and disputes go to the courts of the Netherlands.
            If you live elsewhere in the EU, you keep any protection your own country&apos;s law
            gives you.
          </P>
        </Section>

        <Section title="Contact">
          <P className="text-text-light">
            Questions about these terms or Action Hub:{' '}
            <TextLink href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</TextLink>
            <br />
            Conduct concerns:{' '}
            <TextLink href={`mailto:${SAFEGUARDING_EMAIL}`}>{SAFEGUARDING_EMAIL}</TextLink>
            <br />
            Stichting PauseAI, Box C5957, Kwikstaartlaan 42, 3704GS Zeist, The Netherlands
          </P>
        </Section>

        <P className="text-center mt-6">
          <Link className="text-primary-text underline" href="/">
            &larr; Back to Action Hub
          </Link>
        </P>
      </div>
    </main>
  )
}
