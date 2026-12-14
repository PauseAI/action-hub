'use client'

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'
import Toggle from '@/components/Toggle'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import { orpc } from '@/lib/orpc'
import { FIRST_STEP_BODY_MAX, FIRST_STEP_TITLE_MAX, type FirstStepScope } from '@/lib/first-steps'
import { useToast } from '@/lib/toast'

type Fields = { title: string; body: string; url: string; onlyNewVolunteers: boolean }
const EMPTY: Fields = { title: '', body: '', url: '', onlyNewVolunteers: false }

function TaskForm({
  idPrefix,
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  children,
}: {
  idPrefix: string
  initial: Fields
  submitLabel: string
  busy: boolean
  onSubmit: (fields: Fields) => void
  onCancel?: () => void
  children?: React.ReactNode
}) {
  const [fields, setFields] = useState(initial)
  const set = (key: 'title' | 'body' | 'url') => (e: { target: { value: string } }) =>
    setFields((f) => ({ ...f, [key]: e.target.value }))
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit(fields)
      }}
    >
      <div>
        <FormLabel htmlFor={`${idPrefix}-title`} required>
          Title
        </FormLabel>
        <Input
          id={`${idPrefix}-title`}
          required
          maxLength={FIRST_STEP_TITLE_MAX}
          value={fields.title}
          onChange={set('title')}
        />
      </div>
      <div>
        <FormLabel htmlFor={`${idPrefix}-body`}>Text</FormLabel>
        <Textarea
          id={`${idPrefix}-body`}
          rows={2}
          maxLength={FIRST_STEP_BODY_MAX}
          value={fields.body}
          onChange={set('body')}
        />
      </div>
      <div>
        <FormLabel htmlFor={`${idPrefix}-url`} required>
          Link
        </FormLabel>
        <Input
          id={`${idPrefix}-url`}
          type="url"
          required
          placeholder="https://"
          value={fields.url}
          onChange={set('url')}
        />
      </div>
      <Toggle
        checked={fields.onlyNewVolunteers}
        onChange={(e) => setFields((f) => ({ ...f, onlyNewVolunteers: e.target.checked }))}
      >
        Only for people who sign up after it&apos;s added
      </Toggle>
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

/** Add, edit, reorder, switch off and remove the first steps of one scope. */
export default function FirstStepEditor({ scope }: { scope: FirstStepScope }) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<number | null>(null)
  const [enabled, setEnabled] = useState(true)
  const [removing, setRemoving] = useState<{ id: number; title: string } | null>(null)
  // Remounts the add form, emptying it, after each add.
  const [added, setAdded] = useState(0)

  const { data: tasks } = useQuery(orpc.admin.firstSteps.list.queryOptions({ input: { scope } }))

  const handlers = {
    onSuccess: (r: { message: string }) => {
      showToast(r.message, 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.admin.firstSteps.key() })
    },
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
  }
  const create = useMutation({
    ...orpc.admin.firstSteps.create.mutationOptions(),
    ...handlers,
    onSuccess: (r) => {
      setAdded((n) => n + 1)
      handlers.onSuccess(r)
    },
  })
  const update = useMutation({
    ...orpc.admin.firstSteps.update.mutationOptions(),
    ...handlers,
    onSuccess: (r) => {
      setEditing(null)
      handlers.onSuccess(r)
    },
  })
  const move = useMutation({ ...orpc.admin.firstSteps.move.mutationOptions(), ...handlers })
  const remove = useMutation({
    ...orpc.admin.firstSteps.remove.mutationOptions(),
    ...handlers,
    onSuccess: (r) => {
      setRemoving(null)
      handlers.onSuccess(r)
    },
  })

  if (!tasks) return null

  return (
    <div>
      {tasks.length === 0 ? (
        <P className="text-text-light">No first steps yet.</P>
      ) : (
        <ol className="list-none p-0 m-0 mb-5 flex flex-col divide-y divide-brand-border">
          {tasks.map((task, i) => (
            <li key={task.id} className="py-3">
              {editing === task.id ? (
                <TaskForm
                  idPrefix={`first-step-${task.id}`}
                  initial={{
                    title: task.title,
                    body: task.body ?? '',
                    url: task.url,
                    onlyNewVolunteers: task.onlyNewVolunteers,
                  }}
                  submitLabel="Save"
                  busy={update.isPending}
                  onSubmit={(f) => update.mutate({ id: task.id, ...f, enabled })}
                  onCancel={() => setEditing(null)}
                >
                  <Toggle checked={enabled} onChange={(e) => setEnabled(e.target.checked)}>
                    Shown to volunteers
                  </Toggle>
                </TaskForm>
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 wrap-break-word">
                    <span className="font-bold">{task.title}</span>
                    {!task.enabled && <span className="text-text-light text-sm"> · Off</span>}
                    {task.onlyNewVolunteers && (
                      <span className="text-text-light text-sm"> · New volunteers only</span>
                    )}
                    {task.body && <P className="text-sm m-0">{task.body}</P>}
                    <TextLink
                      className="text-sm block w-fit max-w-full"
                      href={task.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {task.url}
                    </TextLink>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Move ${task.title} up`}
                      disabled={i === 0 || move.isPending}
                      onClick={() => move.mutate({ id: task.id, direction: 'up' })}
                    >
                      ↑
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Move ${task.title} down`}
                      disabled={i === tasks.length - 1 || move.isPending}
                      onClick={() => move.mutate({ id: task.id, direction: 'down' })}
                    >
                      ↓
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit ${task.title}`}
                      onClick={() => {
                        setEnabled(task.enabled)
                        setEditing(task.id)
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove ${task.title}`}
                      onClick={() => setRemoving({ id: task.id, title: task.title })}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      <details className="mt-2">
        <summary className="cursor-pointer font-bold">Add a first step</summary>
        <div className="mt-3">
          <TaskForm
            key={added}
            idPrefix="first-step-new"
            initial={EMPTY}
            submitLabel="Add"
            busy={create.isPending}
            onSubmit={(f) => create.mutate({ scope, ...f })}
          />
        </div>
      </details>

      <ConfirmDialog
        id="confirm-remove-first-step"
        isOpen={removing !== null}
        title={`Remove '${removing?.title}'?`}
        body="Volunteers stop seeing it. To hide it for a while instead, edit it and switch it off."
        confirmLabel="Remove"
        busyLabel="Removing…"
        busy={remove.isPending}
        danger
        onConfirm={() => removing && remove.mutate({ id: removing.id })}
        onClose={() => setRemoving(null)}
      />
    </div>
  )
}
