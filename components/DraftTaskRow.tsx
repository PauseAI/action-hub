'use client'

import { useState } from 'react'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'

export type TaskDraft = { title: string; description: string }

/**
 * A draft project's task as one line, its title with Edit and ×, opening to its fields on Edit
 * or a click on the title. Edits save on blur through `onBlur`.
 */
export default function DraftTaskRow({
  id,
  savedTitle,
  draft,
  outline,
  onChange,
  onBlur,
  onDelete,
  deleting,
}: {
  id: number
  /** The title as saved, shown while the field is blank. */
  savedTitle: string
  draft: TaskDraft
  outline: boolean
  onChange: (draft: TaskDraft) => void
  onBlur: () => void
  onDelete: () => void
  deleting: boolean
}) {
  const [open, setOpen] = useState(false)
  const deleteLabel = outline ? 'Remove' : 'Delete task'
  const title = draft.title.trim() || savedTitle
  return (
    <div className="bg-brand-bg rounded-lg mb-2 border border-brand-border">
      <div className="flex items-center gap-1 py-1 pl-3 pr-1">
        <span className="min-w-0 flex-1 truncate cursor-pointer" onClick={() => setOpen(true)}>
          {title}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={open ? `task-fields-${id}` : undefined}
          aria-label={`${open ? 'Done editing' : 'Edit'} ${title}`}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Done' : 'Edit'}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon
          aria-label={deleteLabel}
          title={deleteLabel}
          onClick={onDelete}
          disabled={deleting}
        >
          ×
        </Button>
      </div>
      {open && (
        <div id={`task-fields-${id}`} className="border-t border-brand-border p-3">
          <div className="mb-3">
            <FormLabel htmlFor={`task-title-${id}`} className="text-sm" required>
              {outline ? 'Outline item' : 'Task title'}
            </FormLabel>
            <Input
              id={`task-title-${id}`}
              type="text"
              value={draft.title}
              autoFocus
              onChange={(e) => onChange({ ...draft, title: e.target.value })}
              onBlur={onBlur}
              placeholder="e.g. Draft copy for homepage"
            />
          </div>
          <FormLabel htmlFor={`task-desc-${id}`} className="text-sm">
            {outline ? 'Note (optional)' : 'Details (optional)'}
          </FormLabel>
          <Textarea
            id={`task-desc-${id}`}
            value={draft.description}
            onChange={(e) => onChange({ ...draft, description: e.target.value })}
            onBlur={onBlur}
            placeholder="More detail about what needs doing…"
            className="min-h-14"
          />
        </div>
      )}
    </div>
  )
}
