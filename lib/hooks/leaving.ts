import { useEffect } from 'react'

/** Has the browser ask before closing or reloading the page while `active`. */
export function useWarnBeforeLeaving(active: boolean) {
  useEffect(() => {
    if (!active) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [active])
}

/**
 * For a form with unsaved answers: warns as above, and also asks before a link opens another of
 * the app's pages, which the browser does not count as leaving.
 */
export function useKeepUnsaved(unsaved: boolean) {
  useWarnBeforeLeaving(unsaved)
  useEffect(() => {
    if (!unsaved) return
    const handler = (e: MouseEvent) => {
      const link = (e.target as Element).closest('a[href]')
      const opensElsewhere = e.ctrlKey || e.metaKey || e.shiftKey || e.altKey
      if (!link || opensElsewhere || link.getAttribute('target') === '_blank') return
      if (!window.confirm('You have unsaved answers. Leave without saving them?')) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    // Capturing, to be asked before the link's own handler moves on.
    document.addEventListener('click', handler, true)
    return () => document.removeEventListener('click', handler, true)
  }, [unsaved])
}
