import { ChevronLeft, Compass, Search as SearchIcon, SlidersHorizontal, Users } from 'lucide-react'
import type { MouseEvent } from 'react'
import type { Route } from '../route'
import type { TandemLayout } from './tandemLayout'

type MobileTab = 'discover' | 'search' | 'together' | 'settings'

const destinations: ReadonlyArray<{ tab: MobileTab; label: string; hash: string; Icon: typeof Compass }> = [
  { tab: 'discover', label: 'Discover', hash: '#discover', Icon: Compass },
  { tab: 'search', label: 'Search', hash: '#search', Icon: SearchIcon },
  { tab: 'together', label: 'Together', hash: '#together', Icon: Users },
  { tab: 'settings', label: 'Settings', hash: '#settings', Icon: SlidersHorizontal },
]

function activeTabFor(route: Route): MobileTab {
  if (route.page === 'search') return 'search'
  if (route.page === 'together') return 'together'
  if (route.page === 'settings' || route.page === 'addons') return 'settings'
  return 'discover'
}

export interface MobileNavProps {
  layout: TandemLayout
  route: Route
  updateReady?: boolean
  onNavigateHash: (event: MouseEvent<HTMLAnchorElement>, hash: string, clearSearch?: boolean) => void
  onFocusSearch: () => void
}

export function MobileNav({ layout, route, updateReady, onNavigateHash, onFocusSearch }: MobileNavProps) {
  // Match TandemApp.kt: Detail overlays the phone bottom bar, keeping only its floating Back affordance.
  if (layout.nav === 'tabs' && route.page === 'detail') return null

  const active = activeTabFor(route)

  function handleSelect(event: MouseEvent<HTMLAnchorElement>, tab: MobileTab, hash: string) {
    if (tab === 'search' && route.page === 'search') {
      event.preventDefault()
      onFocusSearch()
      return
    }
    onNavigateHash(event, hash, tab === 'discover')
  }

  if (layout.nav === 'rail') {
    return (
      <aside className="mobile-rail" aria-label="App navigation">
        <a
          className="mobile-rail-brand"
          href="#discover"
          aria-label="Tandem home"
          onClick={(event) => onNavigateHash(event, '#discover', true)}
        >
          <img src={`${import.meta.env.BASE_URL}tandem.png`} alt="" width="40" height="40" />
        </a>
        <nav className="mobile-rail-nav" aria-label="Main navigation">
          {destinations.map(({ tab, label, hash, Icon }) => {
            const current = active === tab
            return (
              <a
                key={tab}
                className="mobile-rail-item"
                href={hash}
                aria-current={current ? 'page' : undefined}
                onClick={(event) => handleSelect(event, tab, hash)}
              >
                <span className="mobile-rail-pill">
                  <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
                  {tab === 'settings' && updateReady && <span className="mobile-update-dot" aria-label="Update ready" />}
                </span>
                <span className="mobile-rail-label">{label}</span>
              </a>
            )
          })}
        </nav>
      </aside>
    )
  }

  return (
    <nav className="mobile-tabbar" aria-label="Main navigation">
      <div className="mobile-tabbar-items">
        {destinations.map(({ tab, label, hash, Icon }) => {
          const current = active === tab
          return (
            <a
              key={tab}
              className="mobile-tab"
              href={hash}
              aria-current={current ? 'page' : undefined}
              onClick={(event) => handleSelect(event, tab, hash)}
            >
              <span className="mobile-tab-icon">
                <Icon size={24} strokeWidth={1.7} aria-hidden="true" />
                {tab === 'settings' && updateReady && <span className="mobile-update-dot" aria-label="Update ready" />}
              </span>
              <span className="mobile-tab-label">{label}</span>
            </a>
          )
        })}
      </div>
    </nav>
  )
}

export function MobileSubpageBar({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <div className="mobile-subbar">
      <button type="button" className="mobile-subbar-back" onClick={onBack}>
        <ChevronLeft size={20} strokeWidth={2} aria-hidden="true" />
        <span>{label}</span>
      </button>
    </div>
  )
}
