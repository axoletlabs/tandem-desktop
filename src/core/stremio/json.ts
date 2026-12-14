/**
 * Defensive accessors for the JSON addons send. Stremio addons are written independently and
 * vary in field types (`year` as a number, `genres` as a comma string, and so on), so every
 * read is typed and falls back instead of throwing. Only a body that is not JSON at all is an
 * error, and it becomes an [AddonError] whose message can go straight to the UI.
 */

/** A parsed JSON object. Arrays and primitives are rejected by [isObject]. */
export type JsonObject = Record<string, unknown>

/**
 * A user-facing failure from the addon layer. Messages are written to be shown directly in the
 * UI; callers should not replace them with a generic "something went wrong".
 */
export class AddonError extends Error {
  /** HTTP status when the failure came from a response, otherwise null. */
  readonly status: number | null

  constructor(message: string, options: { cause?: unknown; status?: number | null } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'AddonError'
    this.status = options.status ?? null
  }
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Safe URL parser compatible with Safari 16/17 (where `URL.parse` is absent). */
export function parseUrl(raw: string, base?: string): URL | null {
  try {
    return new URL(raw, base)
  } catch {
    return null
  }
}

/** Parses a JSON body, turning a syntax error into the caller's UI message. */
export function parseJson(body: string, errorMessage: string): unknown {
  try {
    return JSON.parse(body) as unknown
  } catch (error) {
    throw new AddonError(errorMessage, { cause: error })
  }
}

/** Parses a body that must be a JSON object, with the same UI message for either failure. */
export function parseJsonObject(body: string, errorMessage: string): JsonObject {
  const parsed = parseJson(body, errorMessage)
  if (!isObject(parsed)) throw new AddonError(errorMessage)
  return parsed
}

/** A string field. Numbers and booleans are not coerced here, matching the Android parser. */
export function stringAt(object: JsonObject, key: string): string | null {
  const value = object[key]
  return typeof value === 'string' ? value : null
}

/** A non-blank primitive as text: strings, numbers and booleans all have a display form. */
export function textAt(object: JsonObject, key: string): string | null {
  const value = object[key]
  if (typeof value === 'string') return value.trim() === '' ? null : value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

/** An integer field. Numeric strings are accepted; fractions and trailing junk are not. */
export function intAt(object: JsonObject, key: string): number | null {
  const value = object[key]
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : null
  if (text === null || !/^[+-]?\d+$/.test(text)) return null
  const parsed = Number(text)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/** A strict boolean field: only the JSON booleans (or "true"/"false") count. */
export function boolAt(object: JsonObject, key: string): boolean | null {
  const value = object[key]
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return null
}

export function arrayAt(object: JsonObject, key: string): unknown[] | null {
  const value = object[key]
  return Array.isArray(value) ? value : null
}

/**
 * A list of strings from an array, a single string (comma separated) or an array of
 * `{ url }` objects, which is how tracker and cast lists sometimes arrive.
 */
export function stringListAt(object: JsonObject, key: string): string[] {
  const value = object[key]
  if (Array.isArray(value)) return stringList(value)
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
  }
  return []
}

/** The elements of a JSON array that can be read as a display string. */
export function stringList(value: readonly unknown[]): string[] {
  const out: string[] = []
  for (const element of value) {
    if (typeof element === 'string') {
      if (element.trim() !== '') out.push(element)
    } else if (typeof element === 'number' || typeof element === 'boolean') {
      const text = String(element)
      if (text.trim() !== '') out.push(text)
    } else if (isObject(element)) {
      const url = stringAt(element, 'url')
      if (url !== null && url.trim() !== '') out.push(url)
    }
  }
  return out
}
