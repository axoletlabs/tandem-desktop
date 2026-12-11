import { ArrowLeft, Bookmark, Compass, Link2, Puzzle, Search as SearchIcon, Settings as SettingsIcon, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { MouseEvent } from 'react'
import type { Episode, MediaType, MetaDetail, MetaPreview, StreamSource } from '../core/models/stremio'
import { mediaUrl, playbackSourceKey, roomStreamError, sourceForRoom, sourceForStream, videoSubtitles } from '../core/playback/source'
import type { PlayableTitle } from '../core/playback/source'
import type { VideoState } from '../core/playback/video'
import { mediaItemFromPreview, progressKey } from '../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../core/library/stremioLibrary'
import type { MovieRequest } from '../core/room/roomModels'
import { parseJoinLink, shareJoinLink } from '../core/room/joinLinks'
import { WatchRoom } from '../core/room/watchRoom'
import { native } from '../native'
import { CatalogRepository } from '../core/stremio/catalogRepository'
import type { CatalogRail, TypeFilter as Filter } from '../core/stremio/catalogRepository'
import { CatalogSearch, cleanSearchInput, distinctTitles } from '../core/stremio/catalogSearch'
import { TypeFilter } from './components/TypeFilter'
import { Detail } from './screens/Detail'
import { Discover } from './screens/Discover'
import type { RailState } from './screens/Discover'
import { Player, playerKey } from './player/Player'
import type { PlaybackPurpose } from './player/Player'
import { Search } from './screens/Search'
import { Together } from './screens/Together'
import { AccountSheet } from './screens/AccountSheet'
import { Addons } from './screens/Addons'
import { Library, libraryPreview } from './screens/Library'
import { Settings } from './screens/Settings'
import { useStremio } from './useStremio'

const destinations = [
  { id: 'discover', label: 'Discover', Icon: Compass },
  { id: 'library', label: 'Library', Icon: Bookmark },
  { id: 'together', label: 'Together', Icon: Link2 },
  { id: 'addons', label: 'Addons', Icon: Puzzle },
  { id: 'settings', label: 'Settings', Icon: SettingsIcon },
] as const

type Page = (typeof destinations)[number]['id']
type Route = { page: Page } | { page: 'detail'; type: MediaType; id: string; episodeId?: string }

function readRoute(): Route {
  const [path, type, id, episodeId] = window.location.hash.slice(1).split('/')
  if (path === 'detail' && (type === 'movie' || type === 'series') && id) {
    try { return { page: 'detail', type, id: decodeURIComponent(id), episodeId: episodeId ? decodeURIComponent(episodeId) : undefined } }
    catch { return { page: 'discover' } }
  }
  return { page: destinations.find((destination) => destination.id === path)?.id ?? 'discover' }
}

type SearchResult = { key: string; items: MetaPreview[]; error: boolean }

export function App() {
  const stremio = useStremio()
  const { services, pushItem } = stremio
  const repository = useMemo(() => new CatalogRepository(native.http, stremio.addonList.manifests, native.catalogCache),
    [stremio.addonList.manifests])
  const [accountSheet, setAccountSheet] = useState(false)
  const [route, setRoute] = useState(readRoute)
  const [room] = useState(() => new WatchRoom(native.room))
  const [roomScreening, setRoomScreening] = useState<PlayableTitle>()
  const [opened, setOpened] = useState<{ selection: PlayableTitle; purpose: PlaybackPurpose; nonce: number }>()
  const [dismissed, setDismissed] = useState<string>()
  const [incomingInvite, setIncomingInvite] = useState<{ link: string; nonce: number }>()
  const playbackNonce = useRef(0)
  const inviteNonce = useRef(0)
  const subscribe = useCallback((listener: () => void) => room.subscribe(listener), [room])
  const getSession = useCallback(() => room.getSession(), [room])
  const session = useSyncExternalStore(subscribe, getSession)
  const roomConnected = ['connecting', 'live', 'reconnecting'].includes(session.phase)
  const guest = roomConnected && session.role === 'guest'
  const host = session.role === 'host' && session.phase === 'live'
  const snapshot = guest ? session.lastState : undefined
  const guestSource = snapshot ? sourceForRoom(snapshot, session) : undefined
  const guestScreening = guestSource && snapshot ? {
    source: guestSource, title: snapshot.title, poster: snapshot.poster,
  } satisfies PlayableTitle : undefined
  const guestKey = guestSource ? `${session.code}|${playbackSourceKey(guestSource)}` : undefined
  const visiblePlayer = guestScreening && guestKey !== dismissed
    ? { selection: guestScreening, purpose: 'guest' as const, nonce: 0 }
    : opened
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

  const learnDetail = useCallback((detail: MetaDetail) => {
    const item = mediaItemFromPreview(detail, detail.videos)
    services.library.remember(item)
    if (item.videos.length) {
      services.library.rememberEpisodes(item.id, item.videos)
      const watched = services.sync.watchedFromRemote(item)
      if (watched.size > 0) services.library.addWatched(watched)
    }
  }, [services])

  const checkpoint = useCallback((title: PlayableTitle, state: VideoState) => {
    if (!title.library) return
    const { item, episode } = title.library
    const key = progressKey(item.id, episode)
    const previous = services.library.entryFor(item.id, episode)
    const finished = state.ended || state.position / state.duration >= .95
    if (finished) {
      services.library.finishProgress(key)
      services.library.markWatched(key)
      pushItem(item, { clearProgress: true })
      return
    }
    services.library.saveProgress(item, episode, Math.round(state.position * 1_000), Math.round(state.duration * 1_000))
    const progress = services.library.entryFor(item.id, episode)
    if (progress || previous) pushItem(item, { progress, clearProgress: !progress })
  }, [pushItem, services])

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
    const subscribeToLinks = native.links.subscribe
    if (!subscribeToLinks) return
    let active = true
    let dispose: (() => void) | undefined
    void subscribeToLinks((url) => {
      if (!active) return
      const target = parseJoinLink(url)
      if (!target) return
      setIncomingInvite({ link: shareJoinLink(target), nonce: ++inviteNonce.current })
      if (window.location.hash !== '#together') {
        window.history.pushState({}, '', '#together')
        setRoute({ page: 'together' })
      }
      if (!['live', 'reconnecting', 'connecting'].includes(room.getSession().phase)) setOpened(undefined)
    }).then((unlisten) => {
      if (active) dispose = unlisten
      else unlisten()
    }).catch(() => undefined)
    return () => { active = false; dispose?.() }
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

  function resumeTitle(entry: ContinueItem) {
    const item = libraryPreview(entry.item)
    previews.current.set(`${item.type}|${item.id}`, item)
    const episode = entry.episode ? `/${encodeURIComponent(entry.episode.id)}` : ''
    navigate(`#detail/${item.type}/${encodeURIComponent(item.id)}${episode}`, true)
  }

  function toggleLibrary(item: MediaItem) {
    const inLibrary = !services.library.isInLibrary(item.id)
    services.library.changeLibraryMembership(item, inLibrary)
    pushItem(item, { inLibrary, removed: !inLibrary })
  }

  function toggleWatched(item: MediaItem, episode: Episode | null) {
    services.library.toggleWatched(progressKey(item.id, episode))
    pushItem(item, {})
  }

  function openPlayer(selection: PlayableTitle, purpose: PlaybackPurpose) {
    playbackNonce.current += 1
    setOpened({ selection, purpose, nonce: playbackNonce.current })
    if (purpose === 'host') setRoomScreening(selection)
  }

  function screenSource(source: StreamSource, title: Omit<PlayableTitle, 'source'>) {
    const playback = sourceForStream(source, title.episode)
    if (!playback) return 'This source has no playable stream.'
    const purpose = visiblePlayer?.purpose === 'solo' ? 'solo' : host ? 'host' : 'solo'
    if (purpose === 'host' && playback.kind === 'direct') {
      if (playback.headers) return 'This stream requires private headers. Choose a shareable source.'
      const error = roomStreamError(playback.url, session.local)
      if (error) return error
    }
    openPlayer({ ...title, source: playback, subtitles: videoSubtitles(source.subtitles ?? []) }, purpose)
  }

  function screenRoomStream(stream?: { title: string; url: string }) {
    if (!stream) {
      setRoomScreening(undefined)
      setOpened(undefined)
      setDismissed(undefined)
      return
    }
    const url = mediaUrl(stream.url)
    if (url) openPlayer({ title: stream.title, source: { kind: 'direct', url } }, 'host')
  }

  function dismissPlayer() {
    if (visiblePlayer?.purpose === 'guest') setDismissed(guestKey)
    setOpened(undefined)
  }

  function watchRoomScreening() {
    if (guest) setDismissed(undefined)
    else if (roomScreening) openPlayer(roomScreening, 'host')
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
    <>
    <div className="app-shell" inert={Boolean(visiblePlayer)}>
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
          <Detail key={`${route.type}|${route.id}|${route.episodeId ?? ''}`} type={route.type} id={route.id}
            episodeId={route.episodeId} repository={repository}
            preview={previews.current.get(`${route.type}|${route.id}`)}
            library={{ saved: stremio.shelf.library.some((item) => item.id === route.id), watched: stremio.shelf.watched,
              progress: stremio.shelf.progress, onLoad: learnDetail, onSave: toggleLibrary, onWatch: toggleWatched }}
            onSelectSource={guest ? undefined : screenSource} onRequestTitle={guest ? requestMovie : undefined} />
        )}
        {route.page === 'together' && <Together room={room} session={session} supportsLan={native.supportsLanRooms}
          invite={incomingInvite} onInviteUsed={() => setIncomingInvite(undefined)}
          screening={guestScreening?.title ?? roomScreening?.title} onScreening={screenRoomStream}
          onWatchScreening={watchRoomScreening} onRequestTitle={lookUpRequest} />}
        {route.page === 'library' && <Library snapshot={stremio.shelf} connected={Boolean(stremio.account)}
          syncing={stremio.syncing} error={stremio.libraryError} onSignIn={() => setAccountSheet(true)}
          onSync={() => { void stremio.syncLibrary() }} onOpen={openTitle} onResume={resumeTitle} />}
        {route.page === 'addons' && <Addons addons={stremio.addonList.addons} syncError={stremio.addonError}
          onSync={() => { void stremio.mirrorAddons() }}
          onInstall={async (url, signal) => {
            const addon = await services.addons.install(url, signal)
            void stremio.mirrorAddons()
            return addon
          }}
          onRemove={(url) => { services.addons.remove(url); void stremio.mirrorAddons() }}
          onEnable={(url, enabled) => services.addons.setEnabled(url, enabled)} />}
        {route.page === 'settings' && <Settings account={stremio.account} onAccount={() => setAccountSheet(true)}
          onCheckUpdates={native.updater?.check} />}
      </main>
    </div>
    {accountSheet && <AccountSheet account={stremio.account} client={services.client} onSignIn={stremio.signIn}
      onSignOut={stremio.signOut} onClose={() => setAccountSheet(false)} />}
    {visiblePlayer && <Player key={`${playerKey(visiblePlayer.selection, visiblePlayer.purpose)}|${visiblePlayer.nonce}`}
      selection={visiblePlayer.selection} purpose={visiblePlayer.purpose} room={room} session={session} repository={repository}
      onBack={dismissPlayer} onRoom={() => { dismissPlayer(); navigate('#together') }}
      onBrowseRequest={(movie) => { dismissPlayer(); lookUpRequest(movie) }} onSource={screenSource} onCheckpoint={checkpoint} />}
    </>
  )
}
