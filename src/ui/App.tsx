import { observeUsage } from '../native/telemetryObserver'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { MouseEvent } from 'react'
import type { Episode, MetaDetail, MetaPreview, StreamSource } from '../core/models/stremio'
import { mediaUrl, playbackSourceKey, roomStreamError, sourceForRoom, sourceForStream, videoSubtitles, webPlaybackError } from '../core/playback/source'
import type { PlayableTitle } from '../core/playback/source'
import type { Checkpoint } from '../core/library/playbackProgress'
import { mediaItemFromPreview, progressKey } from '../core/library/stremioLibrary'
import type { ContinueItem, MediaItem } from '../core/library/stremioLibrary'
import type { MovieRequest } from '../core/room/roomModels'
import { parseJoinLink, shareJoinLink } from '../core/room/joinLinks'
import { WatchRoom } from '../core/room/watchRoom'
import { native } from '../native'
import { capabilitiesOf } from '../native/types'
import { CatalogRepository } from '../core/stremio/catalogRepository'
import type { CatalogRail, RailState, TypeFilter as Filter } from '../core/stremio/catalogRepository'
import { CatalogSearch, cleanSearchInput, distinctTitles } from '../core/stremio/catalogSearch'
import { Detail } from './screens/Detail'
import { Discover } from './screens/Discover'
import type { PlaybackPurpose } from './player/Player'
import { Search } from './screens/Search'

const LazyPlayer = lazy(() => import('./player/Player').then((module) => ({ default: module.Player })))

function activePlayerKey(title: PlayableTitle, purpose: PlaybackPurpose): string {
  return `${purpose}|${playbackSourceKey(title.source)}`
}
import { Together } from './screens/Together'
import { AccountSheet } from './screens/AccountSheet'
import { Addons } from './screens/Addons'
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary'
import { PlayerFallback } from './components/PlayerFallback'
import { Library, libraryPreview } from './screens/Library'
import { Settings } from './screens/Settings'
import { DesktopShell } from './shell/DesktopShell'
import { MobileNav, MobileSubpageBar } from './shell/MobileShell'
import { useTandemLayout } from './shell/useTandemLayout'
import { UpdateBanner } from './pwa/UpdateBanner'
import { usePwa } from './pwa/usePwa'
import { useTorrentsAvailable } from './useTorrentsAvailable'
import { initialRoute, parseRoute } from './route'
import type { Route } from './route'
import { useStremio } from './useStremio'

function bootRoute(): Route {
  let coldDesktopLaunch = false
  if (capabilitiesOf(native).coldStartToDiscover) {
    try {
      coldDesktopLaunch = !window.sessionStorage.getItem('tandem.launched')
      window.sessionStorage.setItem('tandem.launched', '1')
    } catch {
      coldDesktopLaunch = true
    }
  }
  const route = initialRoute(window.location.hash, coldDesktopLaunch, window.location.search)
  if (coldDesktopLaunch && window.location.hash && window.location.hash !== '#discover') {
    window.history.replaceState(null, '', '#discover')
  }
  return route
}

type SearchResult = { key: string; items: MetaPreview[]; error: boolean }

const noUpdates = () => undefined
const noSubscription = () => () => {}

export function App() {
  const layout = useTandemLayout()
  const caps = capabilitiesOf(native)
  const torrents = useTorrentsAvailable()
  const stremio = useStremio()
  const { services, pushItem } = stremio
  const repository = useMemo(() => new CatalogRepository(native.http, stremio.addonList.manifests, native.catalogCache),
    [stremio.addonList.manifests])
  const [accountSheet, setAccountSheet] = useState(false)
  const [libraryExpanded, setLibraryExpanded] = useState(true)
  const [initialBoot] = useState(bootRoute)
  const [route, setRoute] = useState<Route>(initialBoot)
  const [room] = useState(() => new WatchRoom(native.room))
  useEffect(() => observeUsage(native.telemetry, room), [room])
  const [roomScreening, setRoomScreening] = useState<PlayableTitle>()
  const [opened, setOpened] = useState<{ selection: PlayableTitle; purpose: PlaybackPurpose; nonce: number }>()
  const [dismissed, setDismissed] = useState<string>()
  const [incomingInvite, setIncomingInvite] = useState<{ link: string; nonce: number } | undefined>(() =>
    initialBoot.page === 'together' && initialBoot.inviteCode
      ? { link: initialBoot.inviteCode, nonce: 1 }
      : undefined,
  )
  const playbackNonce = useRef(0)
  const inviteNonce = useRef(incomingInvite ? 1 : 0)
  const subscribe = useCallback((listener: () => void) => room.subscribe(listener), [room])
  const getSession = useCallback(() => room.getSession(), [room])
  const session = useSyncExternalStore(subscribe, getSession)
  const roomConnected = ['connecting', 'live', 'reconnecting'].includes(session.phase)
  const guest = roomConnected && session.role === 'guest'
  const host = session.role === 'host' && session.phase === 'live'
  const snapshot = guest ? session.lastState : undefined
  // A guest that cannot play a torrent reads the one the host's computer keeps on the relay.
  const guestSource = snapshot ? sourceForRoom(snapshot, session, !caps.torrents) : undefined
  const guestTorrentBlocked = Boolean(guest && guestSource?.kind === 'torrent' && !caps.torrents)
  const guestScreening = guestSource && snapshot && !guestTorrentBlocked ? {
    source: guestSource, title: snapshot.title, poster: snapshot.poster,
  } satisfies PlayableTitle : undefined
  const guestKey = guestSource ? `${session.code}|${playbackSourceKey(guestSource)}` : undefined
  const activeDismissed = roomConnected ? dismissed : undefined
  const visiblePlayer = guestScreening && guestKey !== activeDismissed
    ? { selection: guestScreening, purpose: 'guest' as const, nonce: 0 }
    : opened
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [rails, setRails] = useState<Record<string, RailState>>({})
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false)
  const busy = roomConnected || Boolean(visiblePlayer)
  const pwa = usePwa(busy)
  const discoverReady = !repository.rails.length || Object.values(rails).some((rail) => rail.status !== 'loading')
  const update = useSyncExternalStore(native.updater?.subscribe ?? noSubscription,
    native.updater?.snapshot ?? noUpdates, noUpdates)
  useLayoutEffect(() => { native.updater?.setBusy(busy) }, [busy])
  useEffect(() => {
    if (discoverReady) return native.updater?.start()
  }, [discoverReady])
  const [search, setSearch] = useState<SearchResult>()
  const [searchAttempt, setSearchAttempt] = useState(0)
  const previews = useRef(new Map<string, MetaPreview>())
  const requests = useRef(new Map<string | undefined, AbortController>())
  const searchInput = useRef<HTMLInputElement>(null)
  const mobileSearchInput = useRef<HTMLInputElement>(null)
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

  const checkpoint = useCallback((title: PlayableTitle, state: Checkpoint) => {
    if (!title.library) return
    const { item, episode } = title.library
    const key = progressKey(item.id, episode)
    const previous = services.library.entryFor(item.id, episode)
    if (state.finished) {
      services.library.finishProgress(key)
      services.library.markWatched(key)
      pushItem(item, { clearProgress: true })
      return
    }
    services.library.saveProgress(item, episode, state.positionMs, state.durationMs)
    if (!state.sync) return
    const progress = services.library.entryFor(item.id, episode)
    if (progress || previous) pushItem(item, { progress, clearProgress: !progress })
  }, [pushItem, services])

  const loadRails = useCallback((retry?: CatalogRail) => {
    const pending = requests.current
    if (retry) pending.get(retry.id)?.abort()
    else {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
    const controller = new AbortController()
    pending.set(retry?.id, controller)
    let replace = !retry
    void repository.loadRails(retry ? [retry] : repository.rails, controller.signal, (updates) => {
      if (replace) setRails(updates)
      else setRails((previous) => ({ ...previous, ...updates }))
      replace = false
    }).finally(() => {
      if (!controller.signal.aborted) pending.delete(retry?.id)
    })
  }, [repository])

  useEffect(() => {
    const pending = requests.current
    loadRails()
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
    // The computer server comes back with the app once it was switched on.
    if (native.computerServer && native.preferences.get('computer-enabled') === 'on') {
      void native.computerServer.start().catch(() => undefined)
    }
  }, [])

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
    const routeChanged = () => {
      const next = parseRoute(window.location.hash, window.location.search)
      setRoute(next)
      if (next.page === 'together' && next.inviteCode) {
        setIncomingInvite({ link: next.inviteCode, nonce: ++inviteNonce.current })
      }
    }
    window.addEventListener('hashchange', routeChanged)
    window.addEventListener('popstate', routeChanged)
    return () => {
      window.removeEventListener('hashchange', routeChanged)
      window.removeEventListener('popstate', routeChanged)
    }
  }, [])

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (searchInput.current && searchInput.current.offsetParent !== null) {
          searchInput.current.focus()
          searchInput.current.select()
        } else {
          if (window.location.hash !== '#search') {
            window.history.pushState({}, '', '#search')
            setRoute({ page: 'search' })
          }
          window.requestAnimationFrame(() => {
            mobileSearchInput.current?.focus()
            mobileSearchInput.current?.select()
          })
        }
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])

  useLayoutEffect(() => {
    if (!main.current || lastPage.current === route.page) return
    main.current.scrollTop = route.page === 'discover' ? lastDiscoverScroll.current : 0
    lastPage.current = route.page
  }, [route.page])

  function navigate(hash: string, fromDetail = false) {
    if (route.page === 'discover') lastDiscoverScroll.current = main.current?.scrollTop ?? 0
    if (window.location.hash === hash) {
      setRoute(parseRoute(hash))
      return
    }
    window.history.pushState({ tandemDetail: fromDetail }, '', hash)
    setRoute(parseRoute(hash))
  }

  function goToHash(event: MouseEvent<HTMLAnchorElement>, hash: string, clearSearch = false) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (clearSearch) {
      lastDiscoverScroll.current = 0
      setQuery('')
      if (main.current) main.current.scrollTop = 0
    }
    navigate(hash)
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
    if (!torrents) {
      const issue = webPlaybackError(playback, { torrents, allowHeaderHls: caps.mse ?? !caps.nativeHls })
      if (issue) return issue
    }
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
    navigate(layout.shell === 'mobile' ? '#search' : '#discover')
  }

  function back(fallback = '#discover') {
    const historyState: unknown = window.history.state
    if (historyState && typeof historyState === 'object' && 'tandemDetail' in historyState && historyState.tandemDetail === true) {
      window.history.back()
    } else {
      navigate(fallback)
    }
  }

  function setSearchQuery(value: string) {
    setQuery(value)
    if (layout.shell === 'desktop' && cleanSearchInput(value).length > 0 && route.page !== 'discover') {
      navigate('#discover')
    }
    if (main.current) main.current.scrollTop = 0
  }

  function updateFilter(next: Filter) {
    setFilter(next)
    if (main.current) main.current.scrollTop = 0
  }

  function refreshDiscover() {
    void native.catalogCache.clear().catch(() => undefined).finally(() => loadRails())
  }

  const showingSearch = route.page === 'search' || (route.page === 'discover' && layout.shell === 'desktop' && hasQuery)
  let searchItems: MetaPreview[] = []
  if (term.length >= 2 && showingSearch) {
    const ranker = new CatalogSearch(term)
    const known = Object.values(rails).flatMap((rail) => rail.status === 'ready' ? rail.items : [])
    const matches = ranker.rank(known.filter((title) => (filter === 'all' || filter === title.type) && ranker.matches(title))).slice(0, 60)
    searchItems = distinctTitles([...(activeSearch?.items ?? []), ...matches])
  }

  const shellClass = `app-shell${route.page === 'detail' ? ' app-shell--detail' : ''}`

  return (
    <>
    <div className={shellClass} inert={Boolean(visiblePlayer)}>
      {layout.shell === 'desktop' ? (
        <DesktopShell
          route={route}
          query={query}
          hasQuery={hasQuery}
          libraryExpanded={libraryExpanded}
          onToggleLibraryExpanded={() => setLibraryExpanded((value) => !value)}
          searchInput={searchInput}
          account={stremio.account}
          update={update}
          pwaUpdateReady={pwa.updateReady}
          onQueryChange={setSearchQuery}
          onNavigateHash={goToHash}
          onOpenAccount={() => setAccountSheet(true)}
        />
      ) : (
        <MobileNav
          layout={layout}
          route={route}
          updateReady={update?.phase === 'ready' || pwa.updateReady}
          onNavigateHash={goToHash}
          onFocusSearch={() => {
            mobileSearchInput.current?.focus()
            mobileSearchInput.current?.select()
          }}
        />
      )}

      <main className="main" ref={main}>
        {layout.shell === 'mobile' && route.page === 'library' && (
          <MobileSubpageBar label="Back" onBack={() => back('#discover')} />
        )}
        {layout.shell === 'mobile' && route.page === 'addons' && (
          <MobileSubpageBar label="Settings" onBack={() => back('#settings')} />
        )}
        {showingSearch && (
          <Search
            query={term}
            rawQuery={query}
            onQueryChange={layout.shell === 'mobile' || (layout.width < 960 && route.page === 'search') ? setSearchQuery : undefined}
            inputRef={mobileSearchInput}
            filter={filter}
            onFilterChange={updateFilter}
            items={searchItems}
            busy={term.length >= 2 && !activeSearch}
            error={activeSearch?.error ?? false}
            onOpen={openTitle}
            onRetry={() => setSearchAttempt((value) => value + 1)}
          />
        )}
        {route.page === 'discover' && !showingSearch && (
          <Discover
            rails={repository.rails}
            states={rails}
            filter={filter}
            onFilterChange={updateFilter}
            continueWatching={stremio.shelf.continueWatching.rail}
            library={stremio.shelf.library}
            onOpen={openTitle}
            onResume={resumeTitle}
            onOpenLibrary={() => navigate('#library', true)}
            onRefresh={layout.shell === 'mobile' || caps.platform === 'web' ? refreshDiscover : undefined}
            retry={loadRails}
          />
        )}
        {route.page === 'detail' && (
          <Detail key={`${route.type}|${route.id}|${route.episodeId ?? ''}`} type={route.type} id={route.id}
            episodeId={route.episodeId} repository={repository}
            preview={previews.current.get(`${route.type}|${route.id}`)}
            library={{ saved: stremio.shelf.library.some((item) => item.id === route.id), watched: stremio.shelf.watched,
              progress: stremio.shelf.progress, onLoad: learnDetail, onSave: toggleLibrary, onWatch: toggleWatched }}
            onSelectSource={guest ? undefined : screenSource} onRequestTitle={guest ? requestMovie : undefined}
            onBack={() => back('#discover')} />
        )}
        {route.page === 'together' && <Together room={room} session={session} supportsLan={caps.lanRooms}
          canHost={caps.hostRooms}
          torrentBlocked={guestTorrentBlocked}
          invite={incomingInvite} onInviteUsed={() => setIncomingInvite(undefined)}
          screening={guestScreening?.title ?? roomScreening?.title} onScreening={screenRoomStream}
          onWatchScreening={watchRoomScreening} onRequestTitle={lookUpRequest}
          onBrowseTitles={() => navigate('#discover')} />}
        {route.page === 'library' && <Library snapshot={stremio.shelf} section={route.section}
          connected={Boolean(stremio.account)} syncing={stremio.syncing} error={stremio.libraryError}
          onSignIn={() => setAccountSheet(true)} onSync={() => { void stremio.syncLibrary() }}
          onOpen={openTitle} onResume={resumeTitle} onRemove={(item) => toggleLibrary(item)}
          onBrowseDiscover={() => navigate('#discover')}
          onSectionChange={(section) => navigate(section === 'all' ? '#library' : '#library/' + section)} />}
        {route.page === 'addons' && <Addons addons={stremio.addonList.addons} syncError={stremio.addonError}
          connected={Boolean(stremio.account)}
          onSync={() => { void stremio.mirrorAddons() }}
          onMove={(url, up) => { services.addons.move(url, up); void stremio.mirrorAddons() }}
          onInstall={async (url, signal) => {
            const addon = await services.addons.install(url, signal)
            void stremio.mirrorAddons()
            return addon
          }}
          onRemove={(url) => { services.addons.remove(url); void stremio.mirrorAddons() }}
          onEnable={(url, enabled) => services.addons.setEnabled(url, enabled)} />}
        {route.page === 'settings' && <Settings account={stremio.account} onAccount={() => setAccountSheet(true)}
          enabledAddons={stremio.addonList.addons.filter((addon) => addon.enabled).length}
          onNavigate={(destination) => navigate('#' + destination, true)}
          update={update} pwa={pwa} busy={busy} />}
      </main>
    </div>
    {pwa.updateReady && !busy && !updateBannerDismissed && route.page !== 'settings' && (
      <UpdateBanner onReload={pwa.applyUpdate} onDismiss={() => setUpdateBannerDismissed(true)} />
    )}
    {accountSheet && <AccountSheet account={stremio.account} client={services.client} onSignIn={stremio.signIn}
      onSignOut={stremio.signOut} onClose={() => setAccountSheet(false)} />}
    {visiblePlayer && (
      <ChunkErrorBoundary title="Player" onClose={dismissPlayer}>
        <Suspense fallback={<PlayerFallback />}>
          <LazyPlayer key={`${activePlayerKey(visiblePlayer.selection, visiblePlayer.purpose)}|${visiblePlayer.nonce}`}
            selection={visiblePlayer.selection} purpose={visiblePlayer.purpose} room={room} session={session} repository={repository}
            onBack={dismissPlayer} onRoom={() => { dismissPlayer(); navigate('#together') }}
            onBrowseRequest={(movie) => { dismissPlayer(); lookUpRequest(movie) }} onSource={screenSource} onCheckpoint={checkpoint} />
        </Suspense>
      </ChunkErrorBoundary>
    )}
    </>
  )
}
