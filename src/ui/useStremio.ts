import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { LibraryStore } from '../core/library/libraryStore'
import { LibraryOutbox } from '../core/library/libraryOutbox'
import type { MediaItem } from '../core/library/stremioLibrary'
import { LibraryPullSuperseded, StremioSync } from '../core/library/stremioSync'
import type { PushItemOptions } from '../core/library/stremioSync'
import { StremioAccountClient } from '../core/stremio/account'
import type { StremioAccount } from '../core/stremio/account'
import { AccountStore } from '../core/stremio/accountStore'
import { AddonStore } from '../core/stremio/addonStore'
import { native } from '../native'

interface Session {
  account: StremioAccount
  abort: AbortController
  keepLocal: boolean
  pulling: boolean
  outbox: LibraryOutbox
}

function createServices() {
  const client = new StremioAccountClient(native.http)
  const library = new LibraryStore({ read: (key) => native.preferences.get(key), write: (key, value) => native.preferences.set(key, value) })
  return {
    client,
    library,
    sync: new StremioSync(client, library),
    credentials: new AccountStore(native.credentials, native.preferences),
    addons: new AddonStore(native.http, native.preferences),
  }
}

export function useStremio() {
  const [services] = useState(createServices)
  const [account, setAccount] = useState<StremioAccount>()
  const [libraryError, setLibraryError] = useState<string>()
  const [addonError, setAddonError] = useState<string>()
  const [syncing, setSyncing] = useState(false)
  const session = useRef<Session | undefined>(undefined)
  const shelf = useSyncExternalStore(services.library.subscribe, services.library.getSnapshot)
  const addonList = useSyncExternalStore(services.addons.subscribe, services.addons.getSnapshot)

  const mirrorAddons = useCallback(async (current = session.current) => {
    if (!current) return
    try {
      await services.addons.mirror(current.account, services.client, current.abort.signal)
      if (!current.abort.signal.aborted) setAddonError(undefined)
    } catch {
      if (!current.abort.signal.aborted) setAddonError('Could not sync addons with Stremio.')
    }
  }, [services])

  const flush = useCallback((current: Session) => {
    const signal = current.abort.signal
    return current.outbox.flush((item, options) => services.sync.pushItem(current.account, item, { ...options, signal }), signal)
  }, [services])

  const syncLibrary = useCallback(async (current = session.current) => {
    if (!current || current.pulling) return
    current.pulling = true
    setSyncing(true)
    setLibraryError(undefined)
    const signal = current.abort.signal
    try {
      for (;;) {
        await flush(current)
        const version = current.outbox.version
        try {
          await services.sync.pull(current.account, {
            keepLocal: current.keepLocal,
            signal,
            shouldApply: () => current.outbox.version === version,
          })
          break
        } catch (error) {
          if (!(error instanceof LibraryPullSuperseded)) throw error
        }
      }
      if (current.keepLocal) {
        await services.sync.pushAll(current.account, { signal })
        current.keepLocal = false
      }
      await flush(current)
    } catch {
      if (!signal.aborted) setLibraryError('Could not sync your Stremio library.')
    } finally {
      current.pulling = false
      if (!signal.aborted) setSyncing(false)
    }
  }, [flush, services])

  const activate = useCallback((next: StremioAccount, keepLocal: boolean) => {
    session.current?.abort.abort()
    const outbox = new LibraryOutbox(native.preferences, `stremio.library-pending.${encodeURIComponent(next.userId || next.email)}`)
    const current: Session = { account: next, abort: new AbortController(), keepLocal, pulling: false, outbox }
    session.current = current
    setAccount(next)
    void syncLibrary(current)
    void mirrorAddons(current)
  }, [mirrorAddons, syncLibrary])

  useEffect(() => {
    let active = true
    void services.credentials.load().then((stored) => {
      if (active && stored && !session.current) activate(stored, false)
    }).catch(() => {
      if (active) setLibraryError('Tandem could not read your saved Stremio sign-in.')
    })
    return () => {
      active = false
      session.current?.abort.abort()
      session.current = undefined
    }
  }, [activate, services])

  const signIn = useCallback(async (next: StremioAccount) => {
    await services.credentials.save(next)
    await services.sync.forget()
    activate(next, true)
  }, [activate, services])

  const signOut = useCallback(async () => {
    const current = session.current
    await services.credentials.clear()
    current?.abort.abort()
    session.current = undefined
    setAccount(undefined)
    setSyncing(false)
    setLibraryError(undefined)
    setAddonError(undefined)
    await services.sync.forget()
    if (current) void services.client.logout(current.account).catch(() => undefined)
  }, [services])

  const pushItem = useCallback((item: MediaItem, options: PushItemOptions) => {
    const current = session.current
    if (!current) return
    current.outbox.add(item, options)
    if (current.pulling) return
    void flush(current).catch(() => {
      if (!current.abort.signal.aborted) setLibraryError('Could not save your library change to Stremio.')
    })
  }, [flush])

  return {
    account, shelf, addonList, syncing, libraryError, addonError, services,
    signIn, signOut, syncLibrary, mirrorAddons, pushItem,
  }
}
