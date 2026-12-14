import {
  Bookmark, ChevronDown, Clock, Compass, Film, Layers,
  Search as SearchIcon, Settings as SettingsIcon, Tv, UserCircle2, Users, X,
} from 'lucide-react'
import type { MouseEvent, RefObject } from 'react'
import { useState } from 'react'
import { displayName, initials } from '../../core/stremio/account'
import type { StremioAccount } from '../../core/stremio/account'
import { native } from '../../native'
import type { UpdateState } from '../../native/updates'
import type { LibrarySection, Route } from '../route'

const librarySubItems: ReadonlyArray<{ section: Exclude<LibrarySection, 'all'>; label: string; Icon: typeof Clock }> = [
  { section: 'recent', label: 'Recently added', Icon: Clock },
  { section: 'movies', label: 'Movies', Icon: Film },
  { section: 'series', label: 'TV shows', Icon: Tv },
]

export interface DesktopShellProps {
  route: Route
  query: string
  hasQuery: boolean
  libraryExpanded: boolean
  onToggleLibraryExpanded: () => void
  searchInput: RefObject<HTMLInputElement | null>
  account?: StremioAccount
  update?: UpdateState
  pwaUpdateReady?: boolean
  onQueryChange: (value: string) => void
  onNavigateHash: (event: MouseEvent<HTMLAnchorElement>, hash: string, clearSearch?: boolean) => void
  onOpenAccount: () => void
}

export function DesktopShell({
  route, query, hasQuery, libraryExpanded, onToggleLibraryExpanded, searchInput, account, update, pwaUpdateReady,
  onQueryChange, onNavigateHash, onOpenAccount,
}: DesktopShellProps) {
  const hasUpdate = update?.phase === 'ready' || Boolean(pwaUpdateReady)

  return (
    <aside className="sidebar">
      <a className="brand" href="#discover" onClick={(event) => onNavigateHash(event, '#discover', true)}>
        <img src={`${import.meta.env.BASE_URL}tandem.png`} alt="" width="24" height="24" />
        <span>Tandem</span>
      </a>

      <div className="sidebar-search" role="search">
        <input
          ref={searchInput}
          type="search"
          aria-label="Search movies and series"
          placeholder="Search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) onQueryChange('')
          }}
        />
        {query ? (
          <button
            className="sidebar-search-action"
            type="button"
            aria-label="Clear search"
            onClick={() => {
              onQueryChange('')
              searchInput.current?.focus()
            }}
          >
            <X size={15} strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : (
          <SearchIcon className="sidebar-search-icon" size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
      </div>

      <nav className="sidebar-nav" aria-label="Main navigation">
        <a
          className="sidebar-item"
          href="#discover"
          onClick={(event) => onNavigateHash(event, '#discover', true)}
          aria-current={(route.page === 'discover' && !hasQuery) || route.page === 'detail' ? 'page' : undefined}
        >
          <Compass size={20} strokeWidth={1.65} aria-hidden="true" />
          <span>Discover</span>
        </a>

        <a
          className="sidebar-item sidebar-item--compact-search"
          href="#search"
          onClick={(event) => onNavigateHash(event, '#search')}
          aria-current={route.page === 'search' ? 'page' : undefined}
          aria-label="Search"
        >
          <SearchIcon size={20} strokeWidth={1.65} aria-hidden="true" />
          <span>Search</span>
        </a>

        <div className="sidebar-section">
          <div className={`sidebar-group-row${route.page === 'library' && (!libraryExpanded || route.section === 'all') ? ' is-current' : ''}`}>
            <a
              className="sidebar-item sidebar-item--group"
              href="#library"
              onClick={(event) => onNavigateHash(event, '#library')}
              aria-current={route.page === 'library' && route.section === 'all' ? 'page' : undefined}
            >
              <Bookmark size={20} strokeWidth={1.65} aria-hidden="true" />
              <span>Library</span>
            </a>
            <button
              type="button"
              className="sidebar-toggle"
              aria-expanded={libraryExpanded}
              aria-controls="sidebar-library-sections"
              aria-label={libraryExpanded ? 'Collapse library' : 'Expand library'}
              onClick={onToggleLibraryExpanded}
            >
              <ChevronDown size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
          <div className="sidebar-subnav" id="sidebar-library-sections" inert={!libraryExpanded}>
            <div className="sidebar-subnav-items">
              {librarySubItems.map(({ section, label, Icon }) => (
                <a
                  key={section}
                  className="sidebar-item sidebar-item--sub"
                  href={`#library/${section}`}
                  onClick={(event) => onNavigateHash(event, `#library/${section}`)}
                  aria-current={route.page === 'library' && route.section === section ? 'page' : undefined}
                >
                  <Icon size={18} strokeWidth={1.65} aria-hidden="true" />
                  <span>{label}</span>
                </a>
              ))}
            </div>
          </div>
        </div>

        <a
          className="sidebar-item"
          href="#together"
          onClick={(event) => onNavigateHash(event, '#together')}
          aria-current={route.page === 'together' ? 'page' : undefined}
        >
          <Users size={20} strokeWidth={1.65} aria-hidden="true" />
          <span>Together</span>
        </a>

        <a
          className="sidebar-item"
          href="#addons"
          onClick={(event) => onNavigateHash(event, '#addons')}
          aria-current={route.page === 'addons' ? 'page' : undefined}
        >
          <Layers size={20} strokeWidth={1.65} aria-hidden="true" />
          <span>Addons</span>
        </a>

        <a
          className="sidebar-item"
          href="#settings"
          onClick={(event) => onNavigateHash(event, '#settings')}
          aria-current={route.page === 'settings' ? 'page' : undefined}
        >
          <SettingsIcon size={20} strokeWidth={1.65} aria-hidden="true" />
          <span>Settings</span>
          {hasUpdate && <span className="update-dot" aria-label="Update ready" />}
        </a>
      </nav>

      <div className="sidebar-footer">
        <SidebarAccount account={account} onClick={onOpenAccount} />
      </div>
    </aside>
  )
}

function SidebarAccount({ account, onClick }: { account?: StremioAccount; onClick: () => void }) {
  const [failedAvatar, setFailedAvatar] = useState<string>()
  const showAvatar = account?.avatar && account.avatar !== failedAvatar
  return (
    <button type="button" className="sidebar-account" onClick={onClick}>
      {account ? (
        showAvatar ? (
          <img
            className="sidebar-account-avatar"
            src={native.artworkUrl(account.avatar!)}
            alt=""
            onError={() => setFailedAvatar(account.avatar)}
          />
        ) : (
          <span className="sidebar-account-avatar" aria-hidden="true">{initials(account)}</span>
        )
      ) : (
        <UserCircle2 size={20} strokeWidth={1.65} aria-hidden="true" />
      )}
      <span className="sidebar-account-label">{account ? displayName(account) : 'Sign in'}</span>
    </button>
  )
}
