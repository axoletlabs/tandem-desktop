import { useCallback, useEffect, useRef, useState } from 'react'
import { isIosDevice, isIosSafariBrowser, isStandaloneDisplayMode } from '../../native/webCapabilities'

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export interface StorageSummary {
  usageBytes: number
  quotaBytes: number
  persisted?: boolean
}

export interface PwaController {
  enabled: boolean
  standalone: boolean
  iosSafari: boolean
  iosOtherBrowser: boolean
  canPromptInstall: boolean
  updateReady: boolean
  checking: boolean
  statusMessage?: string
  storage?: StorageSummary
  install: () => Promise<void>
  checkForUpdate: () => Promise<void>
  applyUpdate: () => void
  reloadApp: () => void
  refreshStorage: () => Promise<void>
}

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000

export function canApplyUpdate(updateReady: boolean, busy: boolean): boolean {
  return updateReady && !busy
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function usePwa(busy: boolean): PwaController {
  const enabled = import.meta.env.MODE === 'web'
  const [standalone, setStandalone] = useState(() => isStandaloneDisplayMode())
  const [iosSafari] = useState(() => isIosSafariBrowser() && !isStandaloneDisplayMode())
  const [iosOtherBrowser] = useState(() => isIosDevice() && !isIosSafariBrowser() && !isStandaloneDisplayMode())
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent>()
  const [updateReady, setUpdateReady] = useState(false)
  const [checking, setChecking] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string>()
  const [storage, setStorage] = useState<StorageSummary>()
  const registrationRef = useRef<ServiceWorkerRegistration | undefined>(undefined)
  const lastCheckAt = useRef(0)
  const reloading = useRef(false)
  const reloadApproved = useRef(false)
  const reloadPending = useRef(false)
  const busyRef = useRef(busy)

  useEffect(() => {
    busyRef.current = busy
    if (!busy && reloadPending.current && !reloading.current) {
      reloading.current = true
      window.location.reload()
    }
  }, [busy])

  const refreshStorage = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return
    try {
      const [estimate, persisted] = await Promise.all([
        navigator.storage.estimate(),
        navigator.storage.persisted?.().catch(() => undefined) ?? Promise.resolve(undefined),
      ])
      setStorage({
        usageBytes: estimate.usage ?? 0,
        quotaBytes: estimate.quota ?? 0,
        persisted,
      })
    } catch {
      // Ignore storage estimate failures in restricted profiles.
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void refreshStorage()

    const media = window.matchMedia?.('(display-mode: standalone)')
    const onDisplayChange = () => setStandalone(isStandaloneDisplayMode())
    media?.addEventListener('change', onDisplayChange)

    const onInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallEvent(event as BeforeInstallPromptEvent)
    }
    const onInstalled = () => {
      setInstallEvent(undefined)
      setStandalone(true)
      void navigator.storage?.persist?.().catch(() => undefined).finally(() => { void refreshStorage() })
    }
    window.addEventListener('beforeinstallprompt', onInstallPrompt)
    window.addEventListener('appinstalled', onInstalled)

    if (isStandaloneDisplayMode()) {
      void navigator.storage?.persist?.().catch(() => undefined).finally(() => { void refreshStorage() })
    }

    return () => {
      media?.removeEventListener('change', onDisplayChange)
      window.removeEventListener('beforeinstallprompt', onInstallPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [enabled, refreshStorage])

  useEffect(() => {
    if (!enabled || import.meta.env.DEV || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
    let active = true
    const swUrl = `${import.meta.env.BASE_URL}sw.js`
    // Capture whether a controller already existed before registration so first-visit clients.claim() never forces a reload.
    const hadController = Boolean(navigator.serviceWorker.controller)

    const onControllerChange = () => {
      if (!hadController || !reloadApproved.current || reloading.current) return
      if (busyRef.current) {
        reloadPending.current = true
        return
      }
      reloading.current = true
      window.location.reload()
    }
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

    const watchInstalling = (worker: ServiceWorker | null) => {
      if (!worker) return
      worker.addEventListener('statechange', () => {
        if (!active) return
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          setUpdateReady(true)
          setStatusMessage('A new version is ready.')
        }
      })
    }

    void navigator.serviceWorker.register(swUrl, { scope: import.meta.env.BASE_URL }).then((registration) => {
      if (!active) return
      registrationRef.current = registration
      lastCheckAt.current = Date.now()
      if (registration.waiting && navigator.serviceWorker.controller) {
        setUpdateReady(true)
      }
      if (registration.installing) watchInstalling(registration.installing)
      registration.addEventListener('updatefound', () => {
        watchInstalling(registration.installing)
      })
    }).catch(() => undefined)

    const onVisibility = () => {
      if (document.hidden || busyRef.current) return
      const registration = registrationRef.current
      if (!registration) return
      if (Date.now() - lastCheckAt.current < UPDATE_CHECK_INTERVAL_MS) return
      lastCheckAt.current = Date.now()
      void registration.update().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisibility)
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    }
  }, [enabled])

  const install = useCallback(async () => {
    if (!installEvent) return
    const event = installEvent
    setInstallEvent(undefined)
    await event.prompt()
    await event.userChoice.catch(() => undefined)
  }, [installEvent])

  const checkForUpdate = useCallback(async () => {
    const registration = registrationRef.current
    if (!registration) {
      setStatusMessage('Tandem is up to date.')
      return
    }
    setChecking(true)
    setStatusMessage(undefined)
    try {
      lastCheckAt.current = Date.now()
      await registration.update()
      if (registration.waiting) {
        setUpdateReady(true)
        setStatusMessage('A new version is ready.')
      } else if (registration.installing) {
        setStatusMessage('Downloading update…')
      } else {
        setStatusMessage('Tandem is up to date.')
      }
    } catch {
      setStatusMessage('Could not check for updates right now.')
    } finally {
      setChecking(false)
    }
  }, [])

  const applyUpdate = useCallback(() => {
    if (!canApplyUpdate(updateReady, busyRef.current)) return
    reloadApproved.current = true
    const waiting = registrationRef.current?.waiting
    if (waiting) {
      waiting.postMessage({ type: 'SKIP_WAITING' })
      return
    }
    reloading.current = true
    window.location.reload()
  }, [updateReady])

  const reloadApp = useCallback(() => {
    if (busyRef.current) return
    reloading.current = true
    window.location.reload()
  }, [])

  return {
    enabled,
    standalone,
    iosSafari,
    iosOtherBrowser,
    canPromptInstall: Boolean(installEvent),
    updateReady,
    checking,
    statusMessage,
    storage,
    install,
    checkForUpdate,
    applyUpdate,
    reloadApp,
    refreshStorage,
  }
}
