import { ArrowLeft, Bookmark, Compass, Link2, Puzzle, Search as SearchIcon, Settings, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { MouseEvent } from 'react'
import appPackage from '../../package.json' with { type: 'json' }
import type { MediaType, MetaPreview, StreamSource } from '../core/models/stremio'
import type { MovieRequest } from '../core/room/roomModels'
import { WatchRoom } from '../core/room/watchRoom'
import { native } from '../native'
import type { CatalogRail, CatalogRepository, TypeFilter as Filter } from '../core/stremio/catalogRepository'
import { CatalogSearch, cleanSearchInput, distinctTitles } from '../core/stremio/catalogSearch'
import { Feedback } from './components/Feedback'
import { TypeFilter } from './components/TypeFilter'
import { Detail } from './screens/Detail'
import { Discover } from './screens/Discover'
import type { RailState } from './screens/Discover'
import { mediaUrl } from './screens/RoomVideo'
import type { Screening } from './screens/RoomVideo'
import { Search } from './screens/Search'
import { Together } from './screens/Together'

const destinations = [
  { id: 'discover', label: 'Discover', Icon: Compass },
  { id: 'library', label: 'Library', Icon: Bookmark },
  { id: 'together', label: 'Together', Icon: Link2 },
  { id: 'addons', label: 'Addons', Icon: Puzzle },
  { id: 'settings', label: 'Settings', Icon: Settings },
] as const

type Page = (typeof destinations)[number]['id']
type Route = { page: Page } | { page: 'detail'; type: MediaType; id: string }

function readRoute(): Route {
  const [path, type, id] = window.location.hash.slice(1).split('/')
  if (path === 'detail' && (type === 'movie' || type === 'series') && id) {
    try { return { page: 'detail', type, id: decodeURIComponent(id) } }
    catch { return { page: 'discover' } }
  }
  return { page: destinations.find((destination) => destination.id === path)?.id ?? 'discover' }
}

type SearchResult = { key: string; items: MetaPreview[]; error: boolean }

export function App({ repository }: { repository: CatalogRepository }) {
  const [route, setRoute] = useState(readRoute)
  const [room] = useState(() => new WatchRoom(native.room))
  const [screening, setScreening] = useState<Screening>()
  const subscribe = useCallback((listener: () => void) => room.subscribe(listener), [room])
  const getSession = useCallback(() => room.getSession(), [room])
  const session = useSyncExternalStore(subscribe, getSession)
  const roomConnected = ['connecting', 'live', 'reconnecting'].includes(session.phase)
  const guest = roomConnected && session.role === 'guest'
  const host = session.role === 'host' && session.phase === 'live'
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [rails, setRails] = useState<Record<string, RailState>>({})
  const [search, setSearch] = useState<SearchResult>()
  const [searchAttempt, setSearchAttempt] = useState(0)
  const previews = useRef(new Map<string, MetaPreview>())
  const requests = useRef(new Map<string, AbortController>())
  const searchInput = useRef<HTMLInputElement>(null)
  const main = useRef<HTMLElement>(null)
  const lastDiscoverScroll = useRef(0)
  const lastPage = useRef(route.page)
  const term = cleanSearchInput(query)
  const hasQuery = term.length > 0
  const searchKey = JSON.stringify([term, filter, searchAttempt])
  const activeSearch = search?.key === searchKey ? search : undefined

  const loadRails = useCallback((targets: readonly CatalogRail[]) => {
    for (const rail of targets) {
      requests.current.get(rail.id)?.abort()
      const controller = new AbortController()
      requests.current.set(rail.id, controller)
      setRails((previous) => ({ ...previous, [rail.id]: { status: 'loading' } }))
      void repository.loadRail(rail, controller.signal).then(
        (items) => {
          if (controller.signal.aborted) return
          requests.current.delete(rail.id)
          setRails((previous) => ({ ...previous, [rail.id]: { status: 'ready', items } }))
        },
        () => {
          if (controller.signal.aborted) return
          requests.current.delete(rail.id)
          setRails((previous) => ({ ...previous, [rail.id]: { status: 'error' } }))
        },
      )
    }
  }, [repository])

  useEffect(() => {
    const pending = requests.current
    loadRails(repository.rails)
    return () => {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
  }, [loadRails, repository])

  useEffect(() => {
    if (term.length < 2) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void repository.search(term, filter, controller.signal).then(
        (items) => { if (!controller.signal.aborted) setSearch({ key: searchKey, items, error: false }) },
        () => { if (!controller.signal.aborted) setSearch({ key: searchKey, items: [], error: true }) },
      )
    }, 225)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [term, filter, repository, searchKey])

  useEffect(() => {
    const leave = () => room.leave()
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [room])

  useEffect(() => {
    const routeChanged = () => setRoute(readRoute())
    window.addEventListener('hashchange', routeChanged)
    window.addEventListener('popstate', routeChanged)
    return () => {
      window.removeEventListener('hashchange', routeChanged)
      window.removeEventListener('popstate', routeChanged)
    }
  }, [])

  useEffect(() => {
    if (route.page !== 'discover') return
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchInput.current?.focus()
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [route.page])

  useLayoutEffect(() => {
    if (!main.current || lastPage.current === route.page) return
    main.current.scrollTop = route.page === 'discover' ? lastDiscoverScroll.current : 0
    lastPage.current = route.page
  }, [route.page])

  function navigate(hash: string, fromDetail = false) {
    if (route.page === 'discover') lastDiscoverScroll.current = main.current?.scrollTop ?? 0
    if (window.location.hash === hash) return
    window.history.pushState({ tandemDetail: fromDetail }, '', hash)
    setRoute(readRoute())
  }

  function goTo(event: MouseEvent<HTMLAnchorElement>, page: Page) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (page === 'discover') {
      lastDiscoverScroll.current = 0
      setQuery('')
      if (main.current) main.current.scrollTop = 0
    }
    navigate(`#${page}`)
  }

  function openTitle(item: MetaPreview) {
    previews.current.set(`${item.type}|${item.id}`, item)
    navigate(`#detail/${item.type}/${encodeURIComponent(item.id)}`, true)
  }

  function screenSource(source: StreamSource, title: string, poster?: string) {
    const url = mediaUrl(source.url ?? undefined)
    if (!host || !url || (!session.local && !url.startsWith('https:'))) return
    setScreening({ url, title, poster })
    navigate('#together')
  }

  function requestMovie(item: MetaPreview) {
    room.request('movie', { imdbId: item.id, title: item.name, poster: item.poster ?? undefined })
    navigate('#together')
  }

  function lookUpRequest(movie: MovieRequest) {
    setFilter('all')
    setSearchQuery(movie.query || movie.title)
    navigate('#discover')
  }

  function back() {
    const historyState: unknown = window.history.state
    if (historyState && typeof historyState === 'object' && 'tandemDetail' in historyState && historyState.tandemDetail === true) {
      window.history.back()
    } else {
      navigate('#discover')
    }
  }

  function setSearchQuery(value: string) {
    setQuery(value)
    if (main.current) main.current.scrollTop = 0
  }

  let searchItems: MetaPreview[] = []
  if (term.length >= 2 && route.page === 'discover') {
    const ranker = new CatalogSearch(term)
    const known = Object.values(rails).flatMap((rail) => rail.status === 'ready' ? rail.items : [])
    const matches = ranker.rank(known.filter((title) => (filter === 'all' || filter === title.type) && ranker.matches(title))).slice(0, 60)
    searchItems = distinctTitles([...(activeSearch?.items ?? []), ...matches])
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#discover" onClick={(event) => goTo(event, 'discover')}>
          <img src="/tandem.png" alt="" width="32" height="32" />
          <span>Tandem</span>
        </a>
        <nav aria-label="Main navigation">
          {destinations.map(({ id, label, Icon }) => (
            <a key={id} href={`#${id}`} onClick={(event) => goTo(event, id)}
              aria-current={route.page === id || (id === 'discover' && route.page === 'detail') ? 'page' : undefined}>
              <Icon size={19} strokeWidth={1.65} aria-hidden="true" />
              <span>{label}</span>
            </a>
          ))}
        </nav>
      </aside>

      {route.page === 'discover' && (
        <header className="toolbar">
          <div className="search-control" role="search">
            <SearchIcon size={18} strokeWidth={1.7} aria-hidden="true" />
            <input ref={searchInput} type="search" aria-label="Search movies and series" placeholder="Search titles"
              value={query} onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape' && query) setSearchQuery('') }} />
            {query
              ? <button className="clear-search" type="button" aria-label="Clear search" onClick={() => {
                  setSearchQuery('')
                  searchInput.current?.focus()
                }}><X size={16} aria-hidden="true" /></button>
              : <kbd aria-hidden="true">Ctrl K</kbd>}
          </div>
          <TypeFilter value={filter} onChange={(value) => {
            setFilter(value)
            if (main.current) main.current.scrollTop = 0
          }} />
        </header>
      )}
      {route.page === 'detail' && (
        <header className="toolbar toolbar--back">
          <button className="control back-button" type="button" onClick={back} aria-label="Back">
            <ArrowLeft size={18} aria-hidden="true" /> Back
          </button>
        </header>
      )}

      <main className="main" ref={main}>
        {route.page === 'discover' && (hasQuery
          ? <Search query={term} items={searchItems} busy={term.length >= 2 && !activeSearch} error={activeSearch?.error ?? false}
              onOpen={openTitle} onRetry={() => setSearchAttempt((value) => value + 1)} />
          : <Discover rails={repository.rails} states={rails} filter={filter} onOpen={openTitle}
              retry={(rail) => loadRails(rail ? [rail] : repository.rails)} />)}
        {route.page === 'detail' && (
          <Detail key={`${route.type}|${route.id}`} type={route.type} id={route.id} repository={repository}
            preview={previews.current.get(`${route.type}|${route.id}`)}
            onSelectSource={host ? screenSource : undefined} onRequestTitle={guest ? requestMovie : undefined} />
        )}
        {route.page === 'together' && <Together room={room} session={session} supportsLan={native.supportsLanRooms}
          screening={screening} onScreening={setScreening} onRequestTitle={lookUpRequest} />}
        {route.page !== 'discover' && route.page !== 'detail' && route.page !== 'together'
          && <RailPage page={route.page} repository={repository} />}
      </main>
    </div>
  )
}

function RailPage({ page, repository }: { page: Exclude<Page, 'discover' | 'together'>; repository: CatalogRepository }) {
  const title = destinations.find(({ id }) => id === page)?.label
  return (
    <section className="screen rail-page" aria-labelledby="page-title">
      <h1 id="page-title">{title}</h1>
      {page === 'library' && <Feedback title="Your library is empty" />}
      {page === 'addons' && (
        <ul className="addon-list inset" aria-label="Installed addons">
          {repository.manifests.map((addon) => (
            <li key={addon.baseUrl}>
              <Puzzle size={20} strokeWidth={1.6} aria-hidden="true" />
              <strong>{addon.name}</strong>
              <span>{addon.resources.map(({ name }) => ({ catalog: 'Catalogs', meta: 'Details', stream: 'Sources', subtitles: 'Subtitles' })[name])
                .filter(Boolean).join(', ')}</span>
            </li>
          ))}
        </ul>
      )}
      {page === 'settings' && (
        <dl className="inset"><div><dt>Version</dt><dd>{appPackage.version}</dd></div></dl>
      )}
    </section>
  )
}
