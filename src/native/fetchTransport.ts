import type { HttpTransport } from '../core/stremio/httpTransport'

export interface FetchTransportOptions {
  /** Report CORS-aware guidance when a cross-origin browser fetch fails while online. */
  browserCors?: boolean
}

export function fetchTransport(
  fetcher: typeof fetch,
  mapUrl = (url: string) => url,
  options: FetchTransportOptions = {},
): HttpTransport {
  return {
    async execute(request, callerSignal) {
      const timeout = AbortSignal.timeout(request.timeoutMs ?? 15_000)
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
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
          signal,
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
        let message = timeout.aborted
          ? 'The request timed out. Check your connection.'
          : 'Could not reach the network. Check your connection and try again.'
        if (!timeout.aborted && options.browserCors && isCrossOriginBlock(targetUrl, error)) {
          message = 'This addon does not allow browser access. Add it in the desktop or Android app.'
        }
        throw new Error(message, { cause: error })
      }
    },
  }
}

function isCrossOriginBlock(url: string, error: unknown): boolean {
  if (!(error instanceof TypeError)) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  if (typeof window === 'undefined' || !window.location?.origin) return false
  const parsed = URL.parse(url, window.location.origin)
  return Boolean(parsed && parsed.origin !== window.location.origin)
}
