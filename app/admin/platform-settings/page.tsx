'use client'

import { useState } from 'react'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ORPCError } from '@orpc/client'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { useCountries } from '@/lib/hooks/countries'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import Toggle from '@/components/Toggle'
import Input from '@/components/ui/Input'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'

type WeeklyEmailInput = { opportunityEmailTo?: string; opportunityEmailReplyTo?: string }

/** Who PauseAI Global's weekly email about opportunities goes to, and where replies to it do. */
function WeeklyEmailAddresses({
  to,
  replyTo,
  busy,
  onSave,
}: {
  to: string | null
  replyTo: string | null
  busy: boolean
  onSave: (input: WeeklyEmailInput) => void
}) {
  // Only what has been typed, so that saving it undoes nobody else's change to the other.
  const [typed, setTyped] = useState<WeeklyEmailInput>({})
  const values = { opportunityEmailTo: to ?? '', opportunityEmailReplyTo: replyTo ?? '', ...typed }
  return (
    <form
      aria-labelledby="weekly-email-heading"
      className="border-y sm:border border-brand-border -mx-4 sm:mx-0 rounded-none sm:rounded-lg p-4 sm:p-6 mt-6"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(typed)
      }}
    >
      <H2 id="weekly-email-heading" className="text-lg font-semibold m-0! mb-3!">
        Weekly email about opportunities
      </H2>
      <P className="text-text-light text-sm">
        PauseAI Global&apos;s, which someone who runs Opportunities checks and sends. Give the
        address of a group, such as a Google Group, and add or remove people there. The email
        can&apos;t be sent until both are filled in.
      </P>
      <FormLabel htmlFor="weekly-email-to">Who gets it</FormLabel>
      <Input
        id="weekly-email-to"
        type="email"
        value={values.opportunityEmailTo}
        onChange={(e) => setTyped((v) => ({ ...v, opportunityEmailTo: e.target.value }))}
      />
      <FormLabel htmlFor="weekly-email-reply-to" className="mt-4">
        Where replies go
      </FormLabel>
      <Input
        id="weekly-email-reply-to"
        type="email"
        value={values.opportunityEmailReplyTo}
        onChange={(e) => setTyped((v) => ({ ...v, opportunityEmailReplyTo: e.target.value }))}
      />
      <Button type="submit" size="sm" className="mt-4" disabled={busy}>
        Save addresses
      </Button>
    </form>
  )
}

export default function PlatformSettingsPage() {
  const { user, loading } = useRequireAdmin()
  const showToast = useToast()
  const queryClient = useQueryClient()

  const { data: settings, isLoading: loadingData } = useQuery({
    ...orpc.admin.platformSettings.get.queryOptions(),
    enabled: !!user?.isAdmin,
  })
  const { countries } = useCountries()
  const { data: chapters = [] } = useQuery(orpc.chapters.list.queryOptions())
  const chapterCountries = new Set(chapters.map((c) => c.country))

  const updateMutation = useMutation({
    ...orpc.admin.platformSettings.update.mutationOptions(),
    onSuccess: () => {
      showToast('Settings saved', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.admin.platformSettings.get.key() })
      void queryClient.invalidateQueries({ queryKey: orpc.maintenance.status.key() })
    },
    onError: (err: unknown) =>
      showToast(
        err instanceof ORPCError && err.code === 'BAD_REQUEST'
          ? err.message
          : 'Failed to save settings',
        'error',
      ),
  })

  const countryMutation = useMutation({
    ...orpc.admin.countries.setEnabled.mutationOptions(),
    onSuccess: (country) => {
      showToast(`${country.name} ${country.enabled ? 'enabled' : 'disabled'}`, 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.countries.list.key() })
    },
    onError: () => showToast('Failed to save settings', 'error'),
  })

  if (loading || loadingData || !user?.isAdmin) return null

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 py-8">
      <H1 className="text-2xl font-bold mb-6">Platform settings</H1>

      <div className="border-y sm:border border-brand-border -mx-4 sm:mx-0 rounded-none sm:rounded-lg p-4 sm:p-6">
        <div className="flex items-center justify-between gap-6 mb-3">
          <H2 className="text-lg font-semibold m-0!">Application approval</H2>
          <Toggle
            aria-label="Require application approval"
            checked={settings?.requireApplicationApproval ?? true}
            disabled={updateMutation.isPending}
            onChange={(e) =>
              updateMutation.mutate({ requireApplicationApproval: e.target.checked })
            }
          />
        </div>
        <P className="text-text-light text-sm">
          When enabled, new volunteers must be reviewed and approved by an admin before gaining
          access. When disabled, volunteers are automatically approved after verifying their email.
        </P>
      </div>

      <div className="border-y sm:border border-brand-border -mx-4 sm:mx-0 rounded-none sm:rounded-lg p-4 sm:p-6 mt-6">
        <div className="flex items-center justify-between gap-6 mb-3">
          <H2 className="text-lg font-semibold m-0!">Maintenance mode</H2>
          <Toggle
            aria-label="Maintenance mode"
            checked={settings?.maintenanceMode ?? false}
            disabled={updateMutation.isPending}
            onChange={(e) => updateMutation.mutate({ maintenanceMode: e.target.checked })}
          />
        </div>
        <P className="text-text-light text-sm">
          When enabled, everyone except super admins is shown a &ldquo;down for maintenance&rdquo;
          page and locked out until it is turned off again. Super admins can still log in and use
          the site as normal.
        </P>
      </div>

      {settings && (
        <WeeklyEmailAddresses
          to={settings.opportunityEmailTo}
          replyTo={settings.opportunityEmailReplyTo}
          busy={updateMutation.isPending}
          onSave={(input) => updateMutation.mutate(input)}
        />
      )}

      <section
        aria-labelledby="countries-heading"
        className="border-y sm:border border-brand-border -mx-4 sm:mx-0 rounded-none sm:rounded-lg p-4 sm:p-6 mt-6"
      >
        <H2 id="countries-heading" className="text-lg font-semibold m-0! mb-3!">
          Countries
        </H2>
        <P className="text-text-light text-sm">
          The countries people can choose when they sign up, set their location or ask to move.
          Disabling one takes it out of those lists; anyone who already gave it keeps it. Approving
          a local group or opening a chapter in a disabled country enables it.
        </P>
        <ul className="divide-y divide-brand-border mt-4">
          {countries.map((c) => (
            <li key={c.code} className="flex items-center justify-between gap-6 py-2">
              <span>
                {c.name}
                {chapterCountries.has(c.code) && (
                  <span className="text-text-light text-sm"> · has a chapter</span>
                )}
              </span>
              <Toggle
                aria-label={c.name}
                checked={c.enabled}
                disabled={countryMutation.isPending && countryMutation.variables.code === c.code}
                onChange={(e) =>
                  countryMutation.mutate({ code: c.code, enabled: e.target.checked })
                }
              />
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
