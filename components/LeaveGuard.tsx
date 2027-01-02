import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import ConfirmDialog from '@/components/ui/ConfirmDialog'

/**
 * Asks before something typed is lost: by closing the page, by a link in the app, or by
 * whatever `leave` is given. `dialog` goes beside the form, not in it. `onLeave` runs once they
 * choose to lose it.
 */
export function useLeaveGuard(unsaved: boolean, onLeave?: () => void) {
  const router = useRouter()
  /** What leaving would do, while the writer is asked. */
  const [next, setNext] = useState<(() => void) | null>(null)
  useEffect(() => {
    if (!unsaved) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    // A link within the app changes page without unloading this one. Next's Link leaves alone a
    // click already prevented.
    const hold = (e: MouseEvent) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>('a[href]')
      const elsewhere = e.ctrlKey || e.metaKey || e.shiftKey || link?.target === '_blank'
      if (!link || elsewhere || link.origin !== window.location.origin) return
      e.preventDefault()
      const to = link.pathname + link.search
      setNext(() => () => router.push(to))
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('click', hold, true)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('click', hold, true)
    }
  }, [unsaved, router])
  return {
    leave: (go: () => void) => (unsaved ? setNext(() => go) : go()),
    dialog: (
      <ConfirmDialog
        isOpen={next !== null}
        title="Leave without saving?"
        body="What you have written since you last saved will be lost."
        confirmLabel="Leave without saving"
        cancelLabel="Keep writing"
        danger
        onConfirm={() => {
          setNext(null)
          onLeave?.()
          next!()
        }}
        onClose={() => setNext(null)}
      />
    ),
  }
}
