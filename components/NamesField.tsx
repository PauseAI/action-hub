'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { addNames, namesIn, removeName, withName } from '@/lib/meetings'
import { textMatches } from '@/lib/text-match'
import { NAME_TAG } from '@/lib/ui-classes'

type Person = { id: number; name: string }

const fold = (name: string) => name.trim().toLowerCase()

/** The people not yet among `names`. Two who share a name need it there twice. */
function notYet(people: Person[], names: string[]) {
  const times = new Map<string, number>()
  for (const name of names) times.set(fold(name), (times.get(fold(name)) ?? 0) + 1)
  return people.filter((p) => {
    const left = times.get(fold(p.name)) ?? 0
    times.set(fold(p.name), left - 1)
    return left <= 0
  })
}

/**
 * Names as tags, kept as text with one to a line (`namesIn`, lib/meetings.ts). Typing offers
 * `people`, and anything else typed can be added as it is, for guests. Backspace in the empty box
 * brings the last one back to edit.
 *
 * What is in the box is the last line of `value` all along, so it is saved, and kept as a draft,
 * whether or not it was made a tag.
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
  people: Person[]
  /** Of the whole text. */
  maxLength: number
}) {
  const [box, setBox] = useState('')
  /** A tag brought back to edit, which goes back whole if it is left as it was. */
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [full, setFull] = useState(false)
  /** Said to a screen reader, as a tag appears or goes away from where the focus is. */
  const [said, setSaid] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = useId()

  // Someone else's text can replace the value, and what was in the box with it.
  const typed = value === box || value.endsWith(`\n${box}`) ? box : ''
  const tags = typed ? value.slice(0, Math.max(0, value.length - typed.length - 1)) : value
  const names = namesIn(tags)
  const guest = typed.trim()
  const member = people.find((p) => fold(p.name) === fold(typed))
  const absent = notYet(people, names)
  const options = [
    ...absent
      .filter((p) => textMatches(p.name, guest))
      .map((p) => ({ key: String(p.id), name: p.name, text: p.name })),
    ...(guest && !member
      ? [
          {
            key: 'guest',
            name: null,
            text: `Add “${guest}” as ${guest.includes(',') ? 'guests' : 'a guest'}`,
          },
        ]
      : []),
  ]
  const shown = open && options.length > 0
  /** Whether what is in the box is a tag already, and no second person has that name. */
  const repeated =
    typed !== editing &&
    names.some((n) => fold(n) === fold(typed)) &&
    !absent.some((p) => fold(p.name) === fold(typed))

  // The focus stays in the box, so the browser does not follow the highlight by itself.
  useEffect(() => {
    if (active >= 0) list.current!.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const close = () => {
    setOpen(false)
    setActive(-1)
  }
  /** Makes `next` the tags, with an empty box, if there is room for them. */
  const settle = (next: string, saying: string) => {
    close()
    setFull(next.length > maxLength)
    if (next.length > maxLength) return
    setBox('')
    setEditing(null)
    onChange(next)
    setSaid(saying)
  }
  const pick = (name: string | null) => {
    if (name !== null) settle(withName(tags, name), `Added ${name}`)
    else if (guest) {
      const whole = typed === editing ? typed : member?.name
      const next = whole ? withName(tags, whole) : addNames(tags, typed)
      const again = repeated || next === tags
      settle(again ? tags : next, again ? `${guest} is already there` : `Added ${guest}`)
    }
  }
  const remove = (index: number) => {
    setFull(false)
    onChange(withName(removeName(tags, index), typed))
    setSaid(`Removed ${names[index]}`)
    input.current!.focus()
  }

  function onKeyDown(e: React.KeyboardEvent) {
    // The keys that choose between characters, in Japanese for one, are not for the list. Safari
    // says so of the last of them only by its key code.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => Math.max(0, Math.min(i + step, options.length - 1)))
    } else if (e.key === 'Enter') {
      // Never sends the form from here: a second Enter is easily pressed.
      e.preventDefault()
      pick((shown && options[active]?.name) || null)
    } else if (e.key === 'Escape') {
      close()
    } else if (e.key === 'Backspace' && !typed && !e.repeat && names.length) {
      e.preventDefault()
      const last = names.length - 1
      setActive(-1)
      setFull(false)
      setBox(names[last])
      setEditing(names[last])
      onChange(withName(removeName(tags, last), names[last]))
      setSaid(`Editing ${names[last]}`)
    }
  }

  return (
    <div>
      <div className="relative">
        <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border-2 border-field-border bg-surface p-2 transition-colors focus-within:border-secondary focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary-dark">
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
            enterKeyHint="enter"
            maxLength={Math.max(0, maxLength - (tags ? tags.length + 1 : 0))}
            className="min-w-40 flex-1 border-0 bg-transparent p-1 text-[1rem] text-brand-text outline-none!"
            value={typed}
            onChange={(e) => {
              setBox(e.target.value)
              setFull(false)
              setOpen(true)
              setActive(-1)
              onChange(withName(tags, e.target.value))
            }}
            onPaste={(e) => {
              // A box of one line would run the names of a pasted list together.
              const pasted = e.clipboardData.getData('text')
              if (!/\r|\n/.test(pasted.trim())) return
              e.preventDefault()
              const { selectionStart, selectionEnd } = e.currentTarget
              const before = typed.slice(0, selectionStart!)
              const after = typed.slice(selectionEnd!)
              settle(addNames(tags, before + pasted + after), 'Added the names pasted')
            }}
            onFocus={() => setOpen(true)}
            // A choice closes the list and leaves the focus here, for the next one.
            onClick={() => setOpen(true)}
            onBlur={(e) => {
              // Still in the box, in a window someone has looked away from.
              if (document.activeElement === e.currentTarget) return
              if (shown && options[active]?.name) pick(options[active].name)
              // Left in, it would be saved a second time.
              else if (repeated) pick(null)
              else close()
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={`${label}: suggestions`}
          hidden={!shown}
          className="absolute top-full right-0 left-0 z-50 m-0 mt-1 max-h-72 list-none overflow-y-auto rounded-lg border border-brand-border bg-surface p-0 py-1 shadow-lg"
          // Keeps the focus in the box, for the scrollbar as well as a choice.
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((o, i) => (
            <li
              key={o.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`cursor-pointer px-3 py-2 text-sm wrap-break-word hover:bg-accent ${i === active ? 'bg-accent' : ''}`}
              onClick={() => pick(o.name)}
            >
              {o.text}
            </li>
          ))}
        </ul>
      </div>
      {full && (
        <p role="alert" className="mt-1 mb-0 text-sm text-error">
          There is no room for more names. Remove some first.
        </p>
      )}
      <p id={`${listId}-help`} className="mt-1 mb-0 text-sm text-text-light">
        Type a name. Press Enter to add someone who is not in the team.
      </p>
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  )
}
