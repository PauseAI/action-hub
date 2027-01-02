'use client'

import { useId, useRef, useState } from 'react'
import { addNames, namesIn, removeName } from '@/lib/meetings'
import { textMatches } from '@/lib/text-match'
import { NAME_TAG } from '@/lib/ui-classes'

/**
 * Names as tags, kept as text with one to a line (`namesIn`, lib/meetings.ts). Typing offers
 * `people`, and anything else typed is added as it is, for guests. Backspace in the empty box brings
 * the last one back to edit.
 */
export default function NamesField({
  id,
  label,
  value,
  onChange,
  people,
  maxLength,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  people: { id: number; name: string }[]
  /** Of the whole text. */
  maxLength: number
}) {
  const [typed, setTyped] = useState('')
  /** A tag brought back to edit, which goes back whole if it is left as it was. */
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  /** Said to a screen reader, as a tag appears or goes away from where the focus is. */
  const [said, setSaid] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const names = namesIn(value)
  const here = new Set(names.map((n) => n.trim().toLowerCase()))
  const guest = typed.trim()
  const matching = people.filter(
    (p) => !here.has(p.name.toLowerCase()) && textMatches(p.name, typed),
  )
  const options = [
    ...matching.map((p) => ({ name: p.name, text: p.name })),
    ...(guest && !people.some((p) => p.name.toLowerCase() === guest.toLowerCase())
      ? [
          {
            name: guest,
            text: `Add \u201c${guest}\u201d as ${guest.includes(',') ? 'guests' : 'a guest'}`,
          },
        ]
      : []),
  ]
  const shown = open && options.length > 0

  const close = () => {
    setOpen(false)
    setActive(-1)
  }
  const add = (text: string) => {
    const next =
      text === editing ? [...(value ? [value] : []), text].join('\n') : addNames(value, text)
    close()
    if (next.length > maxLength) {
      setSaid('There is no room for more names')
      return
    }
    setTyped('')
    setEditing(null)
    if (next === value) return
    onChange(next)
    setSaid(`Added ${text.trim()}`)
  }
  const remove = (index: number) => {
    onChange(removeName(value, index))
    setSaid(`Removed ${names[index]}`)
    input.current!.focus()
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => Math.max(0, Math.min(i + step, options.length - 1)))
    } else if (e.key === 'Enter') {
      // Never sends the form from here: a second Enter is easily pressed.
      e.preventDefault()
      add(shown && active >= 0 ? options[active].name : typed)
    } else if (e.key === 'Escape') {
      close()
    } else if (e.key === 'Backspace' && !typed && names.length) {
      e.preventDefault()
      const last = names.length - 1
      setTyped(names[last])
      setEditing(names[last])
      onChange(removeName(value, last))
      setSaid(`Editing ${names[last]}`)
    }
  }

  return (
    <div className="relative">
      <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border-2 border-field-border bg-surface p-2 transition-colors focus-within:border-secondary">
        {names.length > 0 && (
          <ul aria-label={`${label}, so far`} className="contents">
            {names.map((name, i) => (
              <li key={i} className={`${NAME_TAG} list-none gap-1 pr-1`}>
                <span className="min-w-0 wrap-break-word">{name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-accent disabled:cursor-not-allowed"
                  onClick={() => remove(i)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
          aria-describedby={`${listId}-help`}
          autoComplete="off"
          maxLength={maxLength}
          className="min-w-40 flex-1 border-0 bg-transparent p-1 text-[1rem] text-brand-text focus:outline-none"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value)
            setOpen(true)
            setActive(-1)
          }}
          onFocus={() => setOpen(true)}
          // What was typed and not added would otherwise be left out of the save.
          onBlur={() => add(typed)}
          onKeyDown={onKeyDown}
        />
      </div>
      <p id={`${listId}-help`} className="mt-1 mb-0 text-sm text-text-light">
        Type a name. Press Enter to add someone who is not in the team.
      </p>
      <span role="status" className="sr-only">
        {said}
      </span>
      <ul
        id={listId}
        role="listbox"
        aria-label={`${label}: suggestions`}
        hidden={!shown}
        className="absolute top-full right-0 left-0 z-50 m-0 -mt-5 max-h-72 list-none overflow-y-auto rounded-lg border border-brand-border bg-surface p-0 py-1 shadow-lg"
      >
        {options.map((o, i) => (
          <li
            key={o.text}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            className={`cursor-pointer px-3 py-2 text-sm wrap-break-word hover:bg-accent ${i === active ? 'bg-accent' : ''}`}
            // Keeps the focus in the box, whose blur would add what is typed so far.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => add(o.name)}
          >
            {o.text}
          </li>
        ))}
      </ul>
    </div>
  )
}
