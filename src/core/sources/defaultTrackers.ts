/**
 * Announce and DHT fallbacks used when a room frame carries only an info hash.
 *
 * Stremio addons normally provide tracker `sources`; these are a safety net for relay guests and
 * for magnet-only room snapshots. DHT is the primary discovery path in that case.
 */
export const PUBLIC_TRACKERS: readonly string[] = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.moeking.me:6969/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.tiny-vps.com:6969/announce',
  'udp://tracker.theoks.net:6969/announce',
  'udp://retracker01-msk-virt.corbina.net:80/announce',
  // HTTPS trackers survive carrier networks that drop UDP entirely.
  'https://tracker.tamersunion.org:443/announce',
  'https://tracker1.bt.moack.co.kr:443/announce',
  'http://tracker.openbittorrent.com:80/announce',
]

export const DHT_ROUTERS =
  'router.bittorrent.com:6881,dht.transmissionbt.com:6881,'
  + 'router.utorrent.com:6881,dht.libtorrent.org:25401'
