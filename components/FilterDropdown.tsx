'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import FormLabel from '@/components/FormLabel'
import Input from '@/components/ui/Input'
import { textMatches } from '@/lib/text-match'

export interface FilterOption<T extends string = string> {
  value: T
  label: string
  /** A muted second line under the label, left out of the option's accessible name. */
  description?: string
  indent?: boolean
  header?: boolean
}

/** How wide a compact dropdown's list is at least. */
const COMPACT_LIST_PX = 260
/** The room a list wants below its trigger, before it opens upwards where there is more. */
const ROOM_PX = 300

export function useFilterOptions<const Options extends readonly FilterOption[]>(
  options: Options,
  initial: Options[number]['value'],
) {
  type Value = Options[number]['value']
  const [value, setValue] = useState<Value>(initial)
  const isValue = (v: string): v is Value => options.some((o) => o.value === v)
  return {
    value,
    onChange: (v: string) => {
      if (isValue(v)) setValue(v)
    },
    options,
  }
}

interface Props<T extends string = string> {
  id: string
  label: string
  ariaLabel: string
  value: T
  options: readonly FilterOption<T>[]
  onChange: (value: T) => void
  searchable?: boolean
  // Called with the raw search text as the user types (searchable only). Lets a caller
  // whose full option set isn't loaded client-side (e.g. paged from the server) run its
  // own debounced fetch and feed back a fresh `options` array — the built-in client-side
  // filter above still applies to whatever `options` currently holds.
  onQueryChange?: (query: string) => void
  required?: boolean
  // Full override of the trigger button's classes, for callers that need a
  // custom look (e.g. a colored pill) instead of the default bordered box.
  triggerClassName?: string
  // Full override of an option's rendered content, for a custom look per option
  // (e.g. a colored pill matching that option's own color). Selection/focus
  // highlighting on the row itself still applies underneath.
  renderOption?: (opt: FilterOption<T>) => React.ReactNode
  // Visually hides the <label> above the trigger (still rendered for a11y) —
  // for use inside a card that already has its own heading for the field.
  hideLabel?: boolean
  /**
   * A small pill to sit in a row: it reads as its label while `value` is blank, and as what is
   * chosen otherwise. Its list is as wide as the options need, not as the pill.
   */
  compact?: boolean
  /** Shown on the trigger while `value` matches no option; defaults to "Choose…". */
  placeholderLabel?: string
  /** Renders already open, with focus in the search input when searchable. */
  defaultOpen?: boolean
  /** The list closed without a pick: Escape (or Backspace on an empty search), or a click outside. */
  onClose?: (reason: 'escape' | 'outside') => void
}

export default function FilterDropdown<T extends string>({
  id,
  label,
  ariaLabel,
  value,
  options,
  onChange,
  searchable,
  onQueryChange,
  required,
  triggerClassName,
  renderOption,
  hideLabel,
  compact = false,
  placeholderLabel = 'Choose…',
  defaultOpen = false,
  onClose,
}: Props<T>) {
  const [open, setOpen] = useState(defaultOpen)
  const [query, setQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(-1)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listboxRef = useRef<HTMLDivElement>(null)
  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0, width: 0, up: false })

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      const target = e.target as Node
      if (
        ref.current &&
        !ref.current.contains(target) &&
        listboxRef.current &&
        !listboxRef.current.contains(target)
      ) {
        setOpen(false)
        setQuery('')
        setFocusedIndex(-1)
        onClose?.('outside')
      }
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [onClose])

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current!
    function reposition() {
      const r = trigger.getBoundingClientRect()
      const width = compact ? Math.max(r.width, COMPACT_LIST_PX) : r.width
      // A list wider than its trigger could run off the right of the screen.
      const left = compact ? Math.max(8, Math.min(r.left, window.innerWidth - width - 24)) : r.left
      const below = window.innerHeight - r.bottom
      const up = below < ROOM_PX && r.top > below
      setDropdownPos({
        // The list keeps a small gap from its trigger, which its top margin gives it going down.
        top: (up ? r.top - 8 : r.bottom) + window.scrollY,
        left: left + window.scrollX,
        width,
        up,
      })
    }
    reposition()
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => {
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
    }
  }, [open, compact])

  useEffect(() => {
    if (open && searchable) inputRef.current?.focus()
  }, [open, searchable])

  useEffect(() => {
    if (focusedIndex >= 0 && listboxRef.current) {
      const el = listboxRef.current.children[focusedIndex] as HTMLElement
      el?.scrollIntoView({ block: 'nearest' })
    }
  }, [focusedIndex])

  const chosen = options.find((o) => o.value === value)?.label ?? placeholderLabel
  const isOn = compact && value !== ''
  const selectedLabel = compact && !isOn ? label : chosen

  // A heading stays while anything under it matches, and is never matched itself.
  const matching =
    searchable && query
      ? options.filter(
          (o) =>
            o.header ||
            textMatches(o.label, query) ||
            (!!o.description && textMatches(o.description, query)),
        )
      : options
  const filtered = matching.filter(
    (o, i) => !o.header || (i + 1 < matching.length && !matching[i + 1].header),
  )

  /** Closes the list from inside it; the search input that held focus goes with the list. */
  function closeHere() {
    setOpen(false)
    setQuery('')
    setFocusedIndex(-1)
    if (searchable) triggerRef.current?.focus()
  }

  function select(opt: FilterOption<T>) {
    if (opt.header) return
    onChange(opt.value)
    closeHere()
  }

  function nextSelectableIndex(from: number, direction: 1 | -1): number {
    let i = from + direction
    while (i >= 0 && i < filtered.length && filtered[i]?.header) i += direction
    return Math.max(0, Math.min(i, filtered.length - 1))
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        setOpen(true)
      }
      return
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setFocusedIndex((i) => nextSelectableIndex(i, 1))
        break
      case 'Tab':
        e.preventDefault()
        setFocusedIndex((i) => nextSelectableIndex(i, e.shiftKey ? -1 : 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        setFocusedIndex((i) => nextSelectableIndex(i, -1))
        break
      case 'Enter':
        e.preventDefault()
        if (focusedIndex >= 0 && filtered[focusedIndex]) select(filtered[focusedIndex])
        break
      case 'Escape':
        // Only the list closes, not a dialog it is in, which listens on the document as React does.
        e.nativeEvent.stopImmediatePropagation()
        closeHere()
        onClose?.('escape')
        break
      case 'Backspace':
        if (searchable && query === '') {
          closeHere()
          onClose?.('escape')
        }
        break
    }
  }

  const triggerClass =
    triggerClassName ??
    (compact
      ? `flex items-center rounded-full border-2 px-4 py-2 text-sm text-brand-text font-body cursor-pointer focus:outline-none focus:border-secondary transition-colors ${isOn ? 'border-primary bg-accent' : 'border-field-border bg-surface hover:bg-accent'}`
      : undefined) ??
    'w-full flex items-center justify-between p-3 bg-surface text-brand-text border-2 border-field-border rounded-lg text-base font-body cursor-pointer focus:outline-none focus:border-secondary transition-colors'

  // min-w-[200px]: deliberate minimum to prevent dropdown from collapsing on short labels
  return (
    <div ref={ref} className={compact ? (open && searchable ? 'min-w-52' : '') : 'min-w-[200px]'}>
      <FormLabel
        htmlFor={id}
        required={required}
        className={hideLabel || compact ? 'sr-only' : undefined}
      >
        {label}
      </FormLabel>
      <div className="relative">
        <button
          ref={triggerRef}
          id={searchable && open ? undefined : id}
          type="button"
          aria-label={isOn ? `${ariaLabel}: ${chosen}` : ariaLabel}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-activedescendant={focusedIndex >= 0 ? `${id}-opt-${focusedIndex}` : undefined}
          onClick={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          className={triggerClass}
          tabIndex={searchable && open ? -1 : 0}
        >
          <span className="flex-1 text-left">{selectedLabel}</span>
          <span
            className={`ml-2 ${triggerClassName ? 'text-current opacity-70' : 'text-text-light'}`}
          >
            ▾
          </span>
        </button>
        {searchable && open && (
          <Input
            ref={inputRef}
            id={id}
            type="search"
            aria-label={ariaLabel}
            aria-haspopup="listbox"
            aria-activedescendant={focusedIndex >= 0 ? `${id}-opt-${focusedIndex}` : undefined}
            placeholder="Search…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setFocusedIndex(-1)
              onQueryChange?.(e.target.value)
            }}
            onKeyDown={handleKeyDown}
            className={`absolute inset-0 m-0 ${compact ? 'py-1 text-sm' : ''}`}
          />
        )}
        {open &&
          createPortal(
            <div
              ref={listboxRef}
              role="listbox"
              style={{
                position: 'absolute',
                top: dropdownPos.top,
                left: dropdownPos.left,
                width: dropdownPos.width,
                transform: dropdownPos.up ? 'translateY(-100%)' : undefined,
                zIndex: 9999,
              }}
              className="mt-1 bg-surface border border-brand-border rounded-lg shadow-lg py-1 max-h-72 overflow-y-auto"
            >
              {filtered.map((opt, i) =>
                opt.header ? (
                  <div
                    key={opt.value}
                    role="presentation"
                    className="px-3 pt-2 pb-1 text-xs font-semibold text-text-light uppercase tracking-wide"
                  >
                    {opt.label}
                  </div>
                ) : (
                  <div
                    key={opt.value}
                    id={`${id}-opt-${i}`}
                    role="option"
                    aria-selected={value === opt.value}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => select(opt)}
                    className={`px-3 py-2 cursor-pointer rounded-md hover:bg-accent transition-colors text-sm ${value === opt.value || i === focusedIndex ? 'bg-accent' : ''} ${opt.indent ? 'pl-6' : ''}`}
                  >
                    {renderOption ? (
                      renderOption(opt)
                    ) : opt.description ? (
                      <span className="flex flex-col">
                        <span>{opt.label}</span>
                        <span aria-hidden="true" className="text-xs text-text-light">
                          {opt.description}
                        </span>
                      </span>
                    ) : (
                      opt.label
                    )}
                  </div>
                ),
              )}
              {filtered.length === 0 && (
                <div className="px-3 py-2 text-sm text-text-light">No results</div>
              )}
            </div>,
            document.body,
          )}
      </div>
    </div>
  )
}
