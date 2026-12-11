export interface HttpRequest {
  url: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  redirect?: 'error' | 'follow'
}

export interface HttpResult {
  status: number
  body: string
  headers: Record<string, string>
  finalUrl?: string
}

export interface HttpTransport {
  execute(request: HttpRequest, signal?: AbortSignal): Promise<HttpResult>
}

export class HttpStatusError extends Error {
  constructor(readonly status: number, readonly responseBody: string) {
    super(`HTTP ${status}`)
    this.name = 'HttpStatusError'
  }
}

export function responseBody(response: HttpResult): string {
  if (response.status < 200 || response.status >= 300) {
    throw new HttpStatusError(response.status, response.body)
  }
  return response.body
}
