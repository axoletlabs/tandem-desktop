import type { HttpTransport } from '../core/stremio/httpTransport'

export function fetchTransport(fetcher: typeof fetch, mapUrl = (url: string) => url): HttpTransport {
  return {
    async execute(request, callerSignal) {
      const timeout = AbortSignal.timeout(request.timeoutMs ?? 15_000)
      const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
      const headers = new Headers(request.headers)
      if (!headers.has('Accept')) headers.set('Accept', 'application/json')
      if (request.body !== undefined && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json')
      }

      try {
        const response = await fetcher(mapUrl(request.url), {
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
        const message = timeout.aborted
          ? 'The request timed out. Check your connection.'
          : 'Could not reach the network. Check your connection and try again.'
        throw new Error(message, { cause: error })
      }
    },
  }
}
