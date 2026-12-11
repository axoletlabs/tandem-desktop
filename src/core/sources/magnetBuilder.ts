import { cleanTrackers } from './trackers'

/** Builds the magnet used to obtain metadata; trackers come from the selected stream. */
const HASH = /^[a-f0-9]{40}$/

export function buildMagnet(infoHash: string, trackers: readonly string[]): string {
  const hash = infoHash.trim().toLowerCase()
  if (!HASH.test(hash)) throw new Error('Invalid info hash')
  const clean = cleanTrackers(trackers)
  if (clean.length === 0) return `magnet:?xt=urn:btih:${hash}`
  const extras = clean.map((tracker) => `tr=${encodeQuery(tracker)}`).join('&')
  return `magnet:?xt=urn:btih:${hash}&${extras}`
}

/**
 * Java's `URLEncoder` percent-encodes a form value and writes spaces as `+`; Android then turns
 * those into `%20`. Keep the same byte choices so a magnet built here matches one built there.
 */
function encodeQuery(value: string): string {
  let encoded = ''
  for (const byte of new TextEncoder().encode(value)) {
    const unreserved = (byte >= 0x30 && byte <= 0x39)
      || (byte >= 0x41 && byte <= 0x5a)
      || (byte >= 0x61 && byte <= 0x7a)
      || byte === 0x2d || byte === 0x5f || byte === 0x2e || byte === 0x2a
    if (unreserved) encoded += String.fromCharCode(byte)
    else if (byte === 0x20) encoded += '+'
    else encoded += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return encoded.replaceAll('+', '%20')
}
