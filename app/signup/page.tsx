'use client'

import { useState, useEffect, useCallback, FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Script from 'next/script'
import { useQuery, useMutation } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import FormLabel from '@/components/FormLabel'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import FilterDropdown from '@/components/FilterDropdown'
import Radio from '@/components/Radio'
import { useAuth } from '@/lib/auth-context'
import { orpc } from '@/lib/orpc'
import { SECTION_CARD } from '@/lib/ui-classes'
import {
  NO_LOCAL_GROUP,
  buildLocalGroupOptionsForCountry,
  type LocalGroupOption,
} from '@/lib/filter-options'
import { OTHER_COUNTRY } from '@/lib/countries'
import { useCountries } from '@/lib/hooks/countries'

// Holds the verified Google identity between the initial "Sign up with Google" click
// and the application form submission. No volunteer row exists yet at this point — it's
// only created once completeGoogleSignup succeeds, so an abandoned application never
// leaves a blank ghost row in the admin queue.
interface PendingGoogleAuth {
  credential?: string
  stub?: boolean
  name: string
  email: string
}

// Each step reads its fields from the submitted DOM via FormData rather than React state,
// so browser/password-manager autofill that sets input.value without firing a React-visible
// change event can't silently drop a value (autofill bypasses onChange, but never bypasses
// what's actually in the DOM at submit time).
function textField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

const DRAFT_KEY = 'signup_draft'

type Step = 'account' | 'contact' | 'location' | 'application'
const STEP_LABELS: Record<Step, string> = {
  account: 'Account',
  contact: 'Contact details',
  location: 'Location',
  application: 'Application',
}
// The steps in order; the last one carries the directory choice and submits.
const STEPS: readonly Step[] = ['account', 'contact', 'location', 'application']
const isStep = (v: unknown): v is Step => STEPS.includes(v as Step)

type ContactMethod = 'email' | 'discord' | 'signal' | 'whatsapp'

function PreferredRadio({
  method,
  contactPref,
  onPrefChange,
  disabled,
}: {
  method: ContactMethod
  contactPref: string
  onPrefChange: (v: ContactMethod) => void
  disabled?: boolean
}) {
  return (
    <div className={`mt-1 text-sm ${disabled ? 'opacity-50' : ''}`}>
      <Radio
        name="contactPreference"
        checked={contactPref === method}
        disabled={disabled}
        onChange={() => onPrefChange(method)}
      >
        <span className="text-text-light">Preferred contact method</span>
      </Radio>
    </div>
  )
}

/** Guidance for a field, styled so it can't be mistaken for text already typed into one. */
function FieldHint({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <P
      id={id}
      className="flex gap-2 rounded-md bg-accent/50 px-3 py-2 mb-2 text-sm text-text-light"
    >
      <span aria-hidden="true">ℹ</span>
      <span>{children}</span>
    </P>
  )
}

export default function SignupPage() {
  const router = useRouter()
  const { user, loading, setToken } = useAuth()
  const [error, setError] = useState('')
  // The error shows above the form, so pressing Next at the bottom would otherwise hide it.
  useEffect(() => {
    if (error) document.getElementById('signup-error')?.scrollIntoView({ block: 'center' })
  }, [error])
  const [submitting, setSubmitting] = useState(false)
  const [googleClientId, setGoogleClientId] = useState('')
  const [googleStub, setGoogleStub] = useState(false)
  const [step, setStep] = useState<Step>('account')
  const [restored, setRestored] = useState(false)
  const [draftRecovered, setDraftRecovered] = useState(false)

  // Form fields
  // Set once the application is in, so the draft is not saved again on the way out.
  const [submitted, setSubmitted] = useState(false)
  const [pendingGoogleAuth, setPendingGoogleAuth] = useState<PendingGoogleAuth | null>(null)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [discord, setDiscord] = useState('')
  const [signal, setSignal] = useState('')
  const [whatsapp, setWhatsapp] = useState('')
  const [contactPref, setContactPref] = useState<ContactMethod | ''>('')
  const [contactNotes, setContactNotes] = useState('')
  const [availability, setAvailability] = useState('')
  const [location, setLocation] = useState('')
  const [countryValue, setCountryValue] = useState('')
  const [localGroupValue, setLocalGroupValue] = useState('')
  const [applicationMessage, setApplicationMessage] = useState('')
  const [consentVisible, setConsentVisible] = useState(true)
  const isGoogle = pendingGoogleAuth !== null

  useEffect(() => {
    if (!loading && user) router.replace('/dashboard')
  }, [user, loading, router])

  const { data: localGroupsData } = useQuery(orpc.localGroups.list.queryOptions({ input: {} }))
  const { data: chapters } = useQuery(orpc.chapters.list.queryOptions())
  const { label: countryLabel, options: countryOptions } = useCountries()
  const allLocalGroups: LocalGroupOption[] = localGroupsData?.groups ?? []

  // Restore a pending Google identity and the answers so far (both survive a refresh). The
  // password is never kept, so an email sign-up resumes at the first step.
  useEffect(() => {
    let google: PendingGoogleAuth | null = null
    const storedAuth = sessionStorage.getItem('google_pending_auth')
    if (storedAuth) {
      try {
        google = JSON.parse(storedAuth) as PendingGoogleAuth
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setPendingGoogleAuth(google)
        setName(google.name)
        setStep('contact')
      } catch {
        sessionStorage.removeItem('google_pending_auth')
      }
    }
    const storedDraft = sessionStorage.getItem(DRAFT_KEY)
    if (storedDraft) {
      try {
        const d = JSON.parse(storedDraft) as Record<string, unknown>
        const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '')
        if (!google) setName(str('name'))
        setEmail(str('email'))
        setApplicationMessage(str('applicationMessage'))
        setDiscord(str('discord'))
        setSignal(str('signal'))
        setWhatsapp(str('whatsapp'))
        setContactPref(str('contactPref') as ContactMethod | '')
        setContactNotes(str('contactNotes'))
        setAvailability(str('availability'))
        setLocation(str('location'))
        setCountryValue(str('countryValue'))
        setLocalGroupValue(str('localGroupValue'))
        if (typeof d.consentVisible === 'boolean') setConsentVisible(d.consentVisible)
        if (google && isStep(d.step) && d.step !== 'account') setStep(d.step)
        setDraftRecovered(true)
      } catch {
        sessionStorage.removeItem(DRAFT_KEY)
      }
    }
    // A chapter's invite links here with the address and the chapter's country.
    if (!storedDraft) {
      const invited = new URLSearchParams(window.location.search)
      setEmail(invited.get('email') ?? '')
      setCountryValue(invited.get('country') ?? '')
    }
    setRestored(true)
  }, [])

  // Keep the answers so far, without the password, for the length of the browser session.
  useEffect(() => {
    if (!restored || submitted) return
    sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        step,
        name,
        email,
        applicationMessage,
        discord,
        signal,
        whatsapp,
        contactPref,
        contactNotes,
        availability,
        location,
        countryValue,
        localGroupValue,
        consentVisible,
      }),
    )
  }, [
    restored,
    submitted,
    step,
    name,
    email,
    applicationMessage,
    discord,
    signal,
    whatsapp,
    contactPref,
    contactNotes,
    availability,
    location,
    countryValue,
    localGroupValue,
    consentVisible,
  ])

  // Persist/clear pending Google identity in sessionStorage
  useEffect(() => {
    if (pendingGoogleAuth) {
      sessionStorage.setItem('google_pending_auth', JSON.stringify(pendingGoogleAuth))
    } else {
      sessionStorage.removeItem('google_pending_auth')
    }
  }, [pendingGoogleAuth])

  // Warn before leaving while a Google application is open
  useEffect(() => {
    if (!pendingGoogleAuth) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [pendingGoogleAuth])

  const { data: googleClientIdData } = useQuery({
    ...orpc.auth.googleClientId.queryOptions(),
    staleTime: Infinity,
  })
  useEffect(() => {
    if (googleClientIdData) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGoogleClientId(googleClientIdData.clientId)
      if (googleClientIdData.stub) setGoogleStub(true)
    }
  }, [googleClientIdData])

  const googleAuthMutation = useMutation({
    ...orpc.auth.google.mutationOptions(),
    onSuccess: async (data, variables) => {
      if (data.isPending) {
        setPendingGoogleAuth({
          credential: variables.credential,
          stub: variables.stub,
          name: data.name,
          email: data.email,
        })
        setName(data.name)
        setError('')
        setStep('contact')
      } else if (data.token) {
        await setToken(data.token)
        router.push('/dashboard')
      }
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Google sign-up failed'),
  })
  const completeGoogleSignupMutation = useMutation({
    ...orpc.auth.completeGoogleSignup.mutationOptions(),
  })
  const signupMutation = useMutation({ ...orpc.auth.signup.mutationOptions() })

  const handleGoogleResponse = useCallback(
    (response: { credential: string }) => {
      googleAuthMutation.mutate({ credential: response.credential })
    },
    [googleAuthMutation],
  )

  function handleGoogleStub() {
    googleAuthMutation.mutate(
      { stub: true },
      {
        onError: (err) => setError(err instanceof Error ? err.message : 'Google stub failed'),
      },
    )
  }

  const localGroupOptions = countryValue
    ? buildLocalGroupOptionsForCountry(countryValue, allLocalGroups)
    : []
  const hasLocalGroups = localGroupOptions.some((o) => o.value && o.value !== NO_LOCAL_GROUP)
  const showCityInput = localGroupValue === NO_LOCAL_GROUP || (!!countryValue && !hasLocalGroups)

  function handleCountryChange(value: string) {
    setCountryValue(value)
    setLocalGroupValue('')
  }

  const stepIndex = STEPS.indexOf(step)
  const nextStep: Step | undefined = STEPS[stepIndex + 1]
  // Google stands in for the account step, so there is nothing to go back to from the next.
  const prevStep: Step | undefined =
    stepIndex > 0 && !(isGoogle && STEPS[stepIndex - 1] === 'account')
      ? STEPS[stepIndex - 1]
      : undefined

  function goTo(next: Step) {
    setError('')
    setStep(next)
    window.scrollTo?.({ top: 0 })
  }

  // The answers that go in with the application; a step's handler passes what it has just
  // read, since its setState calls have not landed yet.
  const answers = {
    discord,
    signal,
    whatsapp,
    contactNotes,
    location,
    applicationMessage,
    availability,
  }
  type Answers = typeof answers

  /** Moves on from a step whose answers are valid, submitting from the last one. */
  function advance(latest: Partial<Answers>) {
    if (nextStep) goTo(nextStep)
    else void submit({ ...answers, ...latest })
  }

  function handleAccountStep(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const nameValue = textField(fd, 'name').trim()
    const emailValue = textField(fd, 'email').trim()
    const passwordValue = textField(fd, 'password')
    setName(nameValue)
    setEmail(emailValue)
    setPassword(passwordValue)
    setPasswordConfirm(textField(fd, 'password_confirm'))
    if (!nameValue) return setError('Your name is required')
    if (!/^\S+@\S+\.\S+$/.test(emailValue)) return setError('Enter a valid email address')
    if (passwordValue !== textField(fd, 'password_confirm')) {
      return setError('Passwords do not match')
    }
    if (passwordValue.length < 8) return setError('Password must be at least 8 characters')
    advance({})
  }

  function handleContactStep(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const latest = {
      discord: textField(fd, 'discordHandle'),
      signal: textField(fd, 'signalNumber'),
      whatsapp: textField(fd, 'whatsappNumber'),
      contactNotes: textField(fd, 'contactNotes'),
    }
    setDiscord(latest.discord)
    setSignal(latest.signal)
    setWhatsapp(latest.whatsapp)
    setContactNotes(latest.contactNotes)
    advance(latest)
  }

  function handleLocationStep(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const latest = { location: textField(fd, 'location') }
    setLocation(latest.location)
    if (!countryValue) return setError('Country is required')
    advance(latest)
  }

  function handleApplicationStep(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    const latest = {
      applicationMessage: textField(fd, 'applicationMessage'),
      availability: textField(fd, 'availabilityHoursPerWeek'),
    }
    setApplicationMessage(latest.applicationMessage)
    setAvailability(latest.availability)
    if (latest.applicationMessage.trim().length < 20) {
      return setError('Your application must be at least 20 characters')
    }
    if (!latest.availability) return setError('Availability is required')
    advance(latest)
  }

  async function submit(a: Answers) {
    setError('')
    const optional = (v: string) => v || undefined
    // Owners can always reach the people on their project (R-11), so sign-up doesn't ask.
    // Skills, a bio, analytics and the email choice are set afterwards, from Home and Settings;
    // until then they hear about projects that match their skills.
    const application = {
      applicationMessage: a.applicationMessage,
      discordHandle: optional(a.discord),
      signalNumber: optional(a.signal),
      whatsappNumber: optional(a.whatsapp),
      contactPreference: contactPref || undefined,
      contactNotes: optional(a.contactNotes),
      availabilityHoursPerWeek: Number(a.availability),
      location: optional(a.location),
      country: countryValue,
      localGroup:
        localGroupValue && localGroupValue !== NO_LOCAL_GROUP ? localGroupValue : undefined,
      consentMakeProfileVisibleInDirectory: consentVisible,
      consentContactableByProjectOwners: true,
      consentShareContactInfoWithProjectOwner: false,
      emailDigest: 'match',
    }

    setSubmitting(true)
    try {
      const data = pendingGoogleAuth
        ? await completeGoogleSignupMutation.mutateAsync({
            credential: pendingGoogleAuth.credential,
            stub: pendingGoogleAuth.stub,
            ...application,
          })
        : await signupMutation.mutateAsync({ name, email, password, ...application })
      // An applicant still waiting on a review is signed in too: Home is where they find what
      // they can do in the meantime.
      setSubmitted(true)
      sessionStorage.removeItem(DRAFT_KEY)
      sessionStorage.removeItem('google_pending_auth')
      if (await setToken(data.token)) router.push('/dashboard')
      else
        setError(
          "Your application went in, but we couldn't sign you in just now. Sign in to carry on.",
        )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Signup failed')
    } finally {
      setSubmitting(false)
    }
  }

  const initGoogleButton = useCallback(() => {
    const win = window as Window &
      typeof globalThis & {
        google?: {
          accounts: {
            id: {
              initialize: (c: unknown) => void
              renderButton: (el: Element | null, opts: unknown) => void
            }
          }
        }
      }
    if (!win.google?.accounts?.id || !googleClientId) return
    win.google.accounts.id.initialize({ client_id: googleClientId, callback: handleGoogleResponse })
    const btnEl = document.getElementById('g_signup_btn')
    const btnWidth = Math.min(400, Math.max(200, btnEl?.offsetWidth ?? 350))
    win.google.accounts.id.renderButton(btnEl, {
      theme: 'outline',
      size: 'large',
      width: btnWidth,
      text: 'sign_up_with',
    })
  }, [googleClientId, handleGoogleResponse])

  useEffect(() => {
    initGoogleButton()
  }, [initGoogleButton])

  const contactEmail = pendingGoogleAuth?.email ?? email

  // A plain function rather than a component, so its inputs keep focus across re-renders.
  const contactField = (
    method: 'discord' | 'signal' | 'whatsapp',
    label: string,
    fieldName: string,
    value: string,
    setValue: (v: string) => void,
    placeholder: string,
    autoComplete: string,
  ) => (
    <div className="mb-5">
      <FormLabel htmlFor={method}>{label}</FormLabel>
      <Input
        type="text"
        id={method}
        name={fieldName}
        autoComplete={autoComplete}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          if (e.target.value.trim() === '' && contactPref === method) setContactPref('')
        }}
      />
      <PreferredRadio
        method={method}
        contactPref={contactPref}
        onPrefChange={setContactPref}
        disabled={value.trim() === ''}
      />
    </div>
  )

  const stepIndicator = (
    <ol aria-label="Sign-up steps" className="flex flex-wrap gap-2 list-none p-0 mb-4 text-sm">
      {STEPS.map((s, i) => {
        const done = i < stepIndex || (s === 'account' && isGoogle)
        return (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={`px-3 py-1 rounded-full border ${
              s === step
                ? 'border-primary text-primary font-semibold'
                : done
                  ? 'border-brand-border text-text-light'
                  : 'border-brand-border text-text-light opacity-70'
            }`}
          >
            {done ? '✓ ' : `${i + 1}. `}
            {s === 'account' && isGoogle ? 'Account (Google)' : STEP_LABELS[s]}
          </li>
        )
      })}
    </ol>
  )

  const errorAlert = error && (
    <div
      id="signup-error"
      role="alert"
      className="flex items-center gap-3 p-4 rounded-lg mb-4 bg-red-100 text-red-800 border border-red-300 dark:bg-red-900 dark:text-red-300 dark:border-red-600"
    >
      {error}
    </div>
  )

  // Back, and Next or Submit, at the foot of every step's form.
  const stepButtons = (
    <div className="flex gap-2 mt-3">
      {prevStep && (
        <Button type="button" variant="secondary" onClick={() => goTo(prevStep)}>
          Back
        </Button>
      )}
      {nextStep ? (
        <Button type="submit" className="flex-1">
          Next: {STEP_LABELS[nextStep]}
        </Button>
      ) : (
        <Button type="submit" className="flex-1" disabled={submitting}>
          {submitting ? 'Submitting…' : 'Submit application'}
        </Button>
      )}
    </div>
  )

  // The directory choice is made before anyone can see the profile, so the submitting step asks.
  const consentFields = !nextStep && (
    <div className="mt-6">
      <label className="flex items-center gap-2 font-normal m-0">
        <input
          type="checkbox"
          checked={consentVisible}
          onChange={(e) => setConsentVisible(e.target.checked)}
        />
        Show me in the volunteer directory
      </label>
      <P className="text-sm text-text-light mt-1 mb-0 ml-6">
        Other volunteers can find you and ask to see your contact details. Turn this off and they
        can&apos;t; your chapter&apos;s organisers and PauseAI&apos;s coordinators still can.
      </P>
      <P className="text-sm text-text-light mt-3">
        People on the projects you join can always reach you. Once you&apos;ve applied you can add
        your skills and a few lines about yourself, and choose which emails you get, in your
        settings. You can delete your account at any time. By applying you agree to our{' '}
        <Link className="text-primary-text underline" href="/terms" target="_blank">
          terms of service
        </Link>
        .{' '}
        <Link className="text-primary-text underline" href="/privacy" target="_blank">
          Read our privacy policy
        </Link>
      </P>
    </div>
  )

  const formCard = `${SECTION_CARD} mb-4 overflow-hidden wrap-break-word`

  if (loading) return null

  return (
    <>
      {googleClientId && (
        <Script
          src="https://accounts.google.com/gsi/client"
          strategy="afterInteractive"
          onLoad={initGoogleButton}
        />
      )}
      <main className="container py-5 pb-15">
        <div className="max-w-2xl mx-auto">
          <H1>{isGoogle ? 'Complete your application' : 'Join Action Hub'}</H1>
          <P className="text-text-light mb-6">
            {isGoogle
              ? 'Your Google account is verified. Fill in your details to apply.'
              : 'Connect with PauseAI projects and fellow volunteers.'}
          </P>

          {stepIndicator}
          {errorAlert}
          {draftRecovered && !isGoogle && step === 'account' && (
            <P className="text-sm text-text-light">
              Your answers so far were kept. Enter your password again to carry on.
            </P>
          )}

          {step === 'account' && (googleClientId || googleStub) && (
            <>
              <div className={`${formCard} text-center`}>
                <P className="text-text-light mb-4">Quick sign up with your Google account:</P>
                {googleClientId && <div id="g_signup_btn" className="flex justify-center" />}
                {googleStub && (
                  <Button type="button" variant="outline" size="sm" onClick={handleGoogleStub}>
                    <span>G</span> Sign up with Google (dev stub)
                  </Button>
                )}
              </div>
              <div className="flex items-center my-4 gap-4">
                <hr className="flex-1 border-brand-border" />
                <span className="text-text-light text-sm">or sign up with email</span>
                <hr className="flex-1 border-brand-border" />
              </div>
            </>
          )}

          {step === 'account' && (
            <form method="post" className={formCard} onSubmit={handleAccountStep} noValidate>
              <H2 className="mt-0">Account</H2>
              <div className="mb-5">
                <FormLabel htmlFor="name" required>
                  Your name
                </FormLabel>
                <Input
                  type="text"
                  id="name"
                  name="name"
                  autoComplete="name"
                  required
                  placeholder="How should we call you?"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="mb-5">
                <FormLabel htmlFor="email" required>
                  Email
                </FormLabel>
                <Input
                  type="email"
                  id="email"
                  name="email"
                  autoComplete="email"
                  required
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value)
                    if (e.target.value.trim() === '' && contactPref === 'email') setContactPref('')
                  }}
                />
                <P className="text-sm text-text-light mt-1">
                  Used for login and notifications. Not shown publicly. We send a link to confirm it
                  as soon as you apply.
                </P>
              </div>

              <div className="mb-5">
                <FormLabel htmlFor="password" required>
                  Password
                </FormLabel>
                <Input
                  type="password"
                  id="password"
                  name="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>

              <div className="mb-5">
                <FormLabel htmlFor="password_confirm" required>
                  Confirm password
                </FormLabel>
                <Input
                  type="password"
                  id="password_confirm"
                  name="password_confirm"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  placeholder="Type your password again"
                  value={passwordConfirm}
                  onChange={(e) => setPasswordConfirm(e.target.value)}
                />
              </div>

              {stepButtons}
              <P className="text-center text-text-light mt-4">
                Already have an account?{' '}
                <Link className="text-primary-text underline" href="/login">
                  Login
                </Link>
              </P>
            </form>
          )}

          {step === 'contact' && (
            <form className={formCard} onSubmit={handleContactStep} noValidate>
              <H2 className="mt-0">Contact details</H2>
              {isGoogle && (
                <div className="mb-5">
                  <FormLabel htmlFor="g_name">Your name</FormLabel>
                  <Input type="text" id="g_name" value={name} disabled />
                  <P className="text-sm text-text-light mt-1">
                    From your Google account. To use a different name, change it on your Google
                    account or update it later in your profile settings.
                  </P>
                </div>
              )}
              <P className="text-sm text-text-light mt-1 mb-4">
                Add ways for the people you work with to reach you. All optional.
              </P>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-5">
                {contactField(
                  'discord',
                  'Discord handle',
                  'discordHandle',
                  discord,
                  setDiscord,
                  'username#1234',
                  'off',
                )}
                {contactField('signal', 'Signal', 'signalNumber', signal, setSignal, '+44…', 'tel')}
                {contactField(
                  'whatsapp',
                  'WhatsApp',
                  'whatsappNumber',
                  whatsapp,
                  setWhatsapp,
                  '+44…',
                  'tel',
                )}
                <div className="mb-5">
                  <FormLabel htmlFor="email_display">Contact email</FormLabel>
                  <Input
                    type="text"
                    id="email_display"
                    value={contactEmail}
                    placeholder="The email you sign up with"
                    disabled
                  />
                  <PreferredRadio
                    method="email"
                    contactPref={contactPref}
                    onPrefChange={setContactPref}
                    disabled={contactEmail.trim() === ''}
                  />
                </div>
              </div>

              <div className="mb-5">
                <FormLabel htmlFor="contactNotes">Contact notes</FormLabel>
                <Input
                  type="text"
                  id="contactNotes"
                  name="contactNotes"
                  autoComplete="off"
                  placeholder="e.g., Best to DM me on Discord first"
                  value={contactNotes}
                  onChange={(e) => setContactNotes(e.target.value)}
                />
              </div>
              {stepButtons}
            </form>
          )}

          {step === 'location' && (
            <form className={formCard} onSubmit={handleLocationStep} noValidate>
              <H2 className="mt-0">Location</H2>
              <P className="text-sm text-text-light mt-1 mb-4">
                This puts you in touch with your country&apos;s chapter and the group nearest you.
              </P>
              <div className="mb-5">
                <FilterDropdown
                  id="locationCountry"
                  label="Country"
                  ariaLabel="Select country"
                  value={countryValue}
                  options={countryOptions()}
                  onChange={handleCountryChange}
                  placeholderLabel="Choose a country"
                  searchable
                  required
                />
              </div>
              {countryValue && chapters && !chapters.some((c) => c.country === countryValue) && (
                <P className="text-sm text-text-light -mt-3 mb-5" role="note">
                  There&apos;s no PauseAI chapter for{' '}
                  {countryValue === OTHER_COUNTRY ? 'your country' : countryLabel(countryValue)}{' '}
                  here yet. You can still join: our global organisers will look after you until one
                  opens.
                </P>
              )}
              {countryValue && hasLocalGroups && (
                <div className="mb-5">
                  <FilterDropdown
                    id="locationGroup"
                    label="Local group"
                    ariaLabel="Select local group"
                    value={localGroupValue}
                    options={localGroupOptions}
                    onChange={setLocalGroupValue}
                    searchable
                  />
                </div>
              )}
              {showCityInput && (
                <div className="mb-5">
                  <FormLabel htmlFor="location">City / area</FormLabel>
                  <Input
                    type="text"
                    id="location"
                    name="location"
                    autoComplete="address-level2"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                  />
                </div>
              )}
              {stepButtons}
            </form>
          )}

          {step === 'application' && (
            <form className={formCard} onSubmit={handleApplicationStep} noValidate>
              <H2 className="mt-0">Application</H2>
              <div className="mb-5">
                <FormLabel htmlFor="applicationMessage" required>
                  Your application
                </FormLabel>
                <FieldHint id="applicationMessage-hint">
                  Tell us your connection to PauseAI (if you&apos;re already in our chat app
                  channels, how we know you), why the mission matters to you, and how you&apos;d
                  like to help. Only admins read this; it isn&apos;t on your public profile.
                </FieldHint>
                <Textarea
                  id="applicationMessage"
                  name="applicationMessage"
                  autoComplete="off"
                  required
                  minLength={20}
                  rows={6}
                  aria-describedby="applicationMessage-hint"
                  placeholder="e.g. I joined the Discord in March and would like to help run local events…"
                  value={applicationMessage}
                  onChange={(e) => setApplicationMessage(e.target.value)}
                />
              </div>

              <div className="mb-5">
                <FormLabel htmlFor="availability" required>
                  Hours per week you can give (1–40)
                </FormLabel>
                <Input
                  type="number"
                  id="availability"
                  name="availabilityHoursPerWeek"
                  autoComplete="off"
                  required
                  min={1}
                  max={40}
                  placeholder="e.g., 5"
                  value={availability}
                  onChange={(e) => setAvailability(e.target.value)}
                />
                <P className="text-sm text-text-light mt-1">
                  A rough guess is fine, and you can change it later.
                </P>
              </div>
              {consentFields}
              {stepButtons}
            </form>
          )}
        </div>
      </main>
    </>
  )
}
