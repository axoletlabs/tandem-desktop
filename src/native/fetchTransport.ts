import type { HttpTransport } from '../core/stremio/httpTransport'

export interface FetchTransportOptions {
  /** Report CORS-aware guidance when a cross-origin browser fetch fails while online. */
  browserCors?: boolean
}

function createTimedSignal(timeoutMs: number, callerSignal?: AbortSignal): {
  signal: AbortSignal
  timedOut: () => boolean
  cleanup: () => void
} {
  const controller = new AbortController()
  let expired = false
  const onCallerAbort = () => controller.abort(callerSignal?.reason)
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
  } else {
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = globalThis.setTimeout(() => {
    expired = true
    controller.abort(new DOMException('The request timed out.', 'TimeoutError'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => expired,
    cleanup: () => {
      globalThis.clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    },
  }
}

export function fetchTransport(
  fetcher: typeof fetch,
  mapUrl = (url: string) => url,
  options: FetchTransportOptions = {},
): HttpTransport {
  return {
    async execute(request, callerSignal) {
      const timed = createTimedSignal(request.timeoutMs ?? 15_000, callerSignal)
      const headers = new Headers(request.headers)
      if (!headers.has('Accept')) headers.set('Accept', 'application/json')
      if (request.body !== undefined && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json')
      }
      const targetUrl = mapUrl(request.url)

      try {
        const response = await fetcher(targetUrl, {
          method: request.method ?? 'GET',
          headers,
          body: request.body,
          signal: timed.signal,
          credentials: 'omit',
          redirect: request.redirect,
        })
        return {
          status: response.status,
          body: await response.text(),
          headers: Object.fromEntries(response.headers),
          finalUrl: response.url,
        }
      } catch (error) {
        callerSignal?.throwIfAborted()
        let message = timed.timedOut()
          ? 'The request timed out. Check your connection.'
          : 'Could not reach the network. Check your connection and try again.'
        if (!timed.timedOut() && options.browserCors && isCrossOriginBlock(targetUrl, error)) {
          message = 'This addon does not allow browser access. Add it in the desktop or Android app.'
        }
        throw new Error(message, { cause: error })
      } finally {
        timed.cleanup()
      }
    },
  }
}

function safeUrl(raw: string, base?: string): URL | null {
  try {
    return new URL(raw, base)
  } catch {
    return null
  }
}

function isCrossOriginBlock(url: string, error: unknown): boolean {
  if (!(error instanceof TypeError)) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  if (typeof window === 'undefined' || !window.location?.origin) return false
  const parsed = safeUrl(url, window.location.origin)
  return Boolean(parsed && parsed.origin !== window.location.origin)
}
