import type { NavIcon as Name } from '@/lib/nav'

// Strokes on a 24-unit grid, drawn in the current text colour.
const PATHS: Record<
  Name | 'more' | 'sun' | 'moon' | 'eye' | 'signout' | 'flag' | 'lock',
  string[]
> = {
  home: ['M3 11l9-7 9 7', 'M5 10v10h14V10'],
  inbox: ['M3 7l9 6 9-6', 'M3 6h18v12H3z'],
  tasks: ['M4 4h16v16H4z', 'M8 12l3 3 5-6'],
  projects: ['M4 5h16v14H4z', 'M10 5v14'],
  calls: ['M4 10v4h3l7 4V6L7 10z', 'M18 9a4 4 0 010 6'],
  people: [
    'M9 11a3 3 0 100-6 3 3 0 000 6z',
    'M3 20c0-3 3-5 6-5s6 2 6 5',
    'M16 5a3 3 0 010 6',
    'M18 15c2 1 3 3 3 5',
  ],
  team: ['M12 12a2 2 0 100-4 2 2 0 000 4z', 'M12 3a9 9 0 100 18 9 9 0 000-18z'],
  onboarding: ['M4 13l4 4 4-4', 'M12 13l4 4 4-4', 'M4 7h16'],
  sent: ['M4 14v6h16v-6', 'M12 4v11', 'M8 8l4-4 4 4'],
  overview: ['M4 5h16', 'M4 10h16', 'M4 15h10', 'M4 20h7'],
  opportunities: ['M12 3a9 9 0 100 18 9 9 0 000-18z', 'M15.5 8.5l-2 5-5 2 2-5z'],
  applications: ['M12 5v14', 'M5 12h14'],
  triage: ['M6 21V4', 'M6 4h11l-2 4 2 4H6'],
  chapter: ['M12 11a4 4 0 100-8 4 4 0 000 8z', 'M4 21c0-4 4-6 8-6s8 2 8 6'],
  moves: ['M4 8h14', 'M14 4l4 4-4 4', 'M20 16H6', 'M10 12l-4 4 4 4'],
  group: ['M12 21s-7-6-7-11a7 7 0 0114 0c0 5-7 11-7 11z', 'M12 12a2 2 0 100-4 2 2 0 000 4z'],
  roles: ['M5 4h14v16H5z', 'M9 9h6', 'M9 13h6', 'M9 17h3'],
  shield: ['M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z'],
  duplicates: ['M8 8h12v12H8z', 'M4 16V4h12'],
  actions: ['M12 8v5l3 2', 'M12 3a9 9 0 100 18 9 9 0 000-18z'],
  skills: ['M12 3l3 6 6 1-4.5 4 1 6-5.5-3-5.5 3 1-6L3 10l6-1z'],
  bug: [
    'M9 7a3 3 0 016 0',
    'M7 9h10v6a5 5 0 01-10 0z',
    'M3 13h4',
    'M17 13h4',
    'M4 7l3 2',
    'M20 7l-3 2',
  ],
  outreach: ['M4 4h16v12H8l-4 4z'],
  settings: [
    'M12 15a3 3 0 100-6 3 3 0 000 6z',
    'M12 2v3',
    'M12 19v3',
    'M2 12h3',
    'M19 12h3',
    'M5 5l2 2',
    'M17 17l2 2',
    'M5 19l2-2',
    'M17 7l2-2',
  ],
  clock: ['M12 7v5l3 3', 'M12 3a9 9 0 100 18 9 9 0 000-18z'],
  key: ['M8 15a4 4 0 100-8 4 4 0 000 8z', 'M11 11h10', 'M18 11v3', 'M21 11v2'],
  book: ['M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z', 'M5 17a3 3 0 013-3h11'],
  unconfirmed: ['M3 6h18v12H3z', 'M3 7l9 6 9-6', 'M19 14v3', 'M19 19v.01'],
  more: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  sun: [
    'M12 16a4 4 0 100-8 4 4 0 000 8z',
    'M12 2v2',
    'M12 20v2',
    'M2 12h2',
    'M20 12h2',
    'M5 5l1.5 1.5',
    'M17.5 17.5L19 19',
    'M5 19l1.5-1.5',
    'M17.5 6.5L19 5',
  ],
  moon: ['M21 13A9 9 0 1111 3a7 7 0 0010 10z'],
  eye: ['M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z', 'M12 15a3 3 0 100-6 3 3 0 000 6z'],
  signout: ['M15 4h4v16h-4', 'M10 8l-4 4 4 4', 'M6 12h11'],
  flag: ['M5 21V4', 'M5 4h12l-2 4 2 4H5'],
  lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 018 0v4'],
}

export type IconName = keyof typeof PATHS

export default function NavIcon({
  name,
  className = 'size-4',
}: {
  name: IconName
  className?: string
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      {PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
