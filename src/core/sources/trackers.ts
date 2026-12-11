import { PUBLIC_TRACKERS } from './defaultTrackers'

/**
 * One sanitiser for tracker lists.
 *
 * Stremio addons carry announce URLs in `stream.sources` with the protocol's own `tracker:`
 * prefix (`tracker:udp://…`). A magnet builder strips it; handing the raw value to a torrent
 * server or to libtorrent's announce list makes it an invalid URL, which silently moves peer
 * discovery onto DHT, the slowest path. Both engines go through this module so they cannot drift.
 */
const ALLOWED = ['http://', 'https://', 'udp://']

export function cleanTrackers(sources: readonly string[]): string[] {
  const unique = new Set<string>()
  for (const source of sources) {
    const tracker = source.trim().replace(/^tracker:/, '').trim()
    if (tracker.length === 0) continue
    if (!ALLOWED.some((scheme) => tracker.toLowerCase().startsWith(scheme))) continue
    unique.add(tracker)
  }
  return [...unique]
}

/** The addon's trackers followed by the public fallback list, cleaned once. */
export function trackersWithDefaults(sources: readonly string[]): string[] {
  return cleanTrackers([...sources, ...PUBLIC_TRACKERS])
}
