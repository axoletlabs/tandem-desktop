# Tandem web app

Status: first milestone built on `feat/web-app`, verified in headless WebKit and Chromium, not yet checked on a real iPhone. "Use my computer" was added on 2026-12-15 and its relay path ("Away from home") on 2026-12-17, see below.
Date: 2026-12-17.
Plan: `docs/web-platform-plan.md` on `research/web-platform`.

The web app is the same React code as the Windows app, built as a static site with `pnpm build:web` and served under `/web/`. It is a responsive PWA: phones get the Android layout, tablets and desktops keep the desktop layout.

## What is built

- **Build target.** `vite build --mode web` resolves `src/native/index.ts` to `src/native/web.ts` through a Vite alias, so `@tauri-apps/*`, mpv, the updater and the LAN room transport never enter the bundle. `scripts/check-web-bundle.mjs` fails the build when a desktop package name or command appears in `dist-web/`, and when a service worker precache entry is missing.
- **Capabilities.** `NativeAdapter.capabilities` (see `src/native/types.ts`) is what screens read: `torrents`, `lanRooms`, `hostRooms`, `mpv`, `nativeHls`, `mse`, fullscreen and picture in picture support. Web reports no torrents, no LAN rooms and no hosting.
- **Browse.** Discover, Search, Detail and Sources work from direct addon fetches. A third-party addon without CORS headers fails with "This addon does not allow browser access. Add it in the desktop or Android app."
- **Playback.** Direct HTTP(S) files, HLS (native on Safari with AirPlay allowed, `hls.js` on Chromium and Firefox) and debrid links that arrive as direct URLs. Torrent rows play through a paired computer ("Use my computer", on the Wi-Fi or away from home); without one they stay listed, disabled, with a "Pair your computer" tag. Header-gated files keep the "Needs desktop app" tag. A title with only torrents or header-gated files shows a note on Detail and in Sources. Web never downloads a video into a blob.
- **Shells.** `src/ui/shell/tandemLayout.ts` ports `AdaptiveLayout.kt`: below 600 the Android tab bar (49px plus the safe area), 600 to 839 and short landscape windows the 84px rail, 840 and above the desktop sidebar. `useTandemLayout` sets `data-shell`, `data-nav`, `data-short` and `data-two-panes` on the root before the first paint. Sheets are bottom sheets on phones with a drag handle, centered on portrait tablets and trailing panels in landscape.
- **Together.** Guests join from `web/#/join/CODE`, `#together?code=CODE` or `?code=CODE`. Hosting is off; the lobby says so. A Windows host can share a torrent through the relay. Without a shared URL the guest sees "The host is playing a torrent. Browsers can't join this source." Blocked autoplay shows "Start viewing".
- **PWA.** `viteWebPwa.ts` emits `manifest.webmanifest`, icons (192, 512, maskable 512, Apple 180), `offline.html` and `sw.js`. The worker is network-first for navigation with an offline fallback, cache-first for hashed assets, and never touches media, range requests or other origins. A new build waits until the user taps Reload, and never reloads during playback or a room.
- **Fonts.** The web build loads Latin subsets of Inter (`src/ui/assets/fonts-latin`, about 31 kB each, regenerated with `python3 scripts/subset-inter.py`) and falls back to the full files by `unicode-range` when a title needs another script. The desktop app keeps the full files only.
- **Telemetry.** Batches can report `platform: "web"` with browser-derived device facts (no GPU query). The sender is off until the endpoint accepts `web` and answers the CORS preflight; build with `VITE_WEB_TELEMETRY=1` to enable it.

## Commands

- `pnpm build:web`: typecheck, build `dist-web/`, scan the bundle.
- `pnpm test:web`: build `dist/` and `dist-web/`, then play `tests/web.spec.ts`, `tests/computer.web.spec.ts` and `tests/relay.web.spec.ts` with `playwright.web.config.ts`. The HTTPS bundle is built with `VITE_ENGINE_URL=http://127.0.0.1:4180/engine`, the address of the stand-in relay of `tests/relayFixture.ts`; `pnpm build:web` alone builds the real address. Browsers live in the ignored `.tool-cache/playwright` (`PLAYWRIGHT_BROWSERS_PATH=.tool-cache/playwright pnpm exec playwright install --with-deps chromium webkit`). The suite needs `ffmpeg` to cut the HLS fixture.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib`: the Rust unit tests, among them the "Use my computer" server.
- `node scripts/serve-web-preview.mjs --port 4178`: serve a build at `http://127.0.0.1:4178/web/` with the production cache headers.

## Verified

Playwright projects: WebKit at 390×844 and 932×430 (iPhone user agent, touch, 3x), WebKit at 834×1112 (iPad), Chromium at 390×844 and 1440×900. The suite needs `ffmpeg` for the HLS fixture.

- Every project opens Discover, waits for a late second catalog, checks the shell kind, asserts zero horizontal overflow and a layout shift below 0.01, searches, opens a detail, checks the Sources sheet (torrent rows carry `aria-disabled` and the "Pair your computer" tag, header-gated rows the "Needs desktop app" tag), plays an MP4 and then an HLS playlist (native URL on WebKit, `blob:` MediaSource on Chromium), and reports zero console errors.
- Every project joins a mocked relay room from `#/join/CODE` without host controls, sees the torrent message, then follows the host’s playhead when the shared MP4 becomes available.
- WebKit and Chromium both check the manifest and icons, that the first service worker activation does not reload the page, that the shell loads offline from the cache, that the offline page answers once the shell entry is removed, and that a new build waits for the Reload tap, replaces the cache and leaves one shell cache behind.
- WebKit runs with reduced motion and asserts transitions are off.

Measured on the commit that ships this document, headless, on one Linux box, gzip as the production host serves it:

| Build output | raw | gzip |
| --- | --- | --- |
| `index-*.js` (entry, needed for first paint) | 467.6 kB | 143.6 kB |
| `index-*.css` + `inter-latin-*.css` | 88.9 kB | 15.8 kB |
| Inter Latin subsets, four weights, loaded on Discover | 129.0 kB | already compressed |
| Inter full files, fetched only for a title outside the Latin range | 465.6 kB | already compressed |
| Player + SubtitleAppearance + qrcode, lazy | 63.4 kB | 21.6 kB |
| `hls.js`, lazy, Chromium and Firefox HLS only | 578.8 kB | 180.5 kB |

Discover transfers about 289 kB on a first visit (script, styles, Latin Inter). The service worker precaches every script and stylesheet plus the Latin subsets, so the offline shell is complete and a deploy cannot strand a running page without a chunk.

| First contentful paint, median of 5 cold loads | shell |
| --- | --- |
| WebKit 390×844, local server | 475 ms |
| Chromium 390×844, local server | 376 ms |
| Chromium 390×844, 4× CPU throttle, 1.6 Mbit/s, 150 ms | 2.34 s |
| Chromium 1440×900, local server | 436 ms |
| WebKit 390×844 through `https://p<port>.imlucky.me`, real Cinemeta | 0.99 s |

Layout shift on Discover is 0.000 in every project.

## Limits

- Torrents never play from the HTTPS site on their own. With the default addons a title only has torrents, so web users need a direct or debrid addon, the Windows and Android apps, or "Use my computer" below: a computer running the desktop app, on the same Wi-Fi or anywhere through the relay.
- A `<video>` element cannot send custom headers. Header-gated MP4 links are unavailable on web; header-gated HLS plays only where `hls.js` can run.
- Safari on iPhone plays H.264/AAC and HEVC in MP4 and HLS. When Safari cannot open an MKV or decode a track, the player shows the format message.
- iPhone has no element fullscreen: the Fullscreen button uses the system player, which replaces the custom controls. AirPlay has no in-app picker; use Control Center.
- Hosting rooms needs the Windows or Android app.
- CI only runs on pushes to `main` and on dispatch, so the web job gives no signal on a pull request until that trigger changes.

## Can the HTTPS app play from a computer on the Wi-Fi?

No. An HTTPS page cannot play `http://<lan-ip>:<port>/...` in a video element, in WebKit or in Chromium, so "Use my computer" cannot stream from the PC into the app at `tandem.axolet.com/web/`.

Measured with `scripts/mixed-content/server.mjs` and `scripts/mixed-content/run.mjs` on 2026-12-14. The page was served over HTTPS through the `agenturl` tunnel and the media over plain HTTP from a private address (`172.17.0.1:4191`), which is what a home PC looks like. Loopback (`127.0.0.1`, `localhost`) is exempt from mixed content rules, so a test against it proves nothing.

| Page | Engine | `<video src="http://…/test.mp4">` | `fetch`, XHR, `WebSocket` to the PC |
| --- | --- | --- | --- |
| `https://` | WebKit 390×844 (iPhone user agent) | blocked, `MediaError` 4 | blocked |
| `https://` | Chromium 390×844 and 1440×900 | blocked, `MediaError` 4 | blocked |
| `http://`, served by the same address as the media | WebKit 390×844 | plays (readyState 4, 33 s) | allowed (the WebSocket was refused by the test server on purpose) |
| `http://`, same address | Chromium 390×844 and 1440×900 | plays | allowed |

What the engines said:

- WebKit: `[blocked] The page at https://… requested insecure content from http://172.17.0.1:4191/stream/token/test.mp4. This content was blocked and must be served over HTTPS.`
- Chromium: `Mixed Content: … was loaded over HTTPS, but requested an insecure video 'http://172.17.0.1:4191/stream/token/test.mp4'. This content should also be served over HTTPS.` and `This request was not upgraded to HTTPS because its URL's host is an IP address.`

Why, from the sources:

- The Mixed Content spec makes audio and video upgradeable, never plainly allowed, and skips the upgrade when the host is an IP address ([spec 4.1](https://w3c.github.io/webappsec-mixed-content/)).
- Chrome has upgraded mixed audio and video since version 80 and blocked what cannot upgrade ([Chromium blog](https://blog.chromium.org/2019/10/no-more-mixed-messages-about-https.html)). Since Chrome 142 a granted Local Network Access permission exempts local requests from mixed content ([Chrome for Developers](https://developer.chrome.com/blog/local-network-access)); headless Chromium grants nothing, and iOS has no such prompt.
- Safari 18 upgrades images and media to HTTPS ([WebKit blog](https://webkit.org/blog/15865/webkit-features-in-safari-18-0/)) and, per `MixedContentChecker.cpp` on the `safari-7619` branch, does not upgrade an IP host, so it blocks it. Safari 17 loaded mixed media with a warning. Local Network Access in WebKit is behind a preference that defaults off.
- No iOS setting allows mixed media in Safari. Chrome's `InsecureContentAllowedForUrls` policy is desktop only.

To repeat the spike: run the server with `SPIKE_MEDIA_HOST` set to a private address of the machine, expose the page port with `agenturl <page port>`, then run `run.mjs` against both page URLs. The HLS playlist played on the HTTP page in Chromium and failed with `MediaError` 4 in this WebKit build; the desktop app serves progressive files only, so that does not affect the feature.

Consequence for "Use my computer": the PC itself must serve the page over plain HTTP on the Wi-Fi, so the page and the video share one HTTP origin. That is what the desktop app does, from its own copy of the app bundle.

## Use my computer

A phone on the same Wi-Fi can play torrents through the Tandem desktop app. The computer serves the page itself over plain HTTP, because of the mixed content result above, so the page and the video share one origin. A phone anywhere else does the same through the Tandem relay, from the HTTPS site; that is the next section, "Away from home: through the relay".

How it works:

- **Desktop app.** `src-tauri/src/computer.rs` runs one HTTP listener while "Use my computer" is switched on: TCP 8988 when it is free, otherwise an ephemeral port. It serves the app bundle that is already inside the program, with a `<script type="application/json" id="tandem-computer">` block added before `</head>`, and a small API under `/__tandem`. The listener takes every network interface, so Windows Defender Firewall asks the first time; the switch stays on across launches. The pane shows the computer's own IPv4 address for phones to open.
- **Pairing.** Settings shows a six-digit code that works once and expires after ten minutes. `POST /__tandem/pair` exchanges it for a token: the phone keeps it in `localStorage` and in memory for as long as the page is open (so a browser in private mode that refuses storage still works for that visit), the computer keeps it in `computer-pairing.json` in its data folder, so one pairing survives restarts on both sides. Five wrong codes from one phone lock pairing for a minute. "New code" replaces the code. "Forget this phone" (`DELETE /__tandem/pair`) and "Forget all phones" end pairings on both sides, and a forgotten phone's streams end with them. A pairing the disk cannot save is not made, and its code is not spent.
- **Streams.** `POST /__tandem/streams` takes a magnet and the addon's file hints and runs the two steps of `torrent_start`: resolve the metadata, pick the file with a port of `pickFile`, activate it. The answer carries a media URL, `/__tandem/streams/{id}/media`, which the `lan_media` range proxy serves from the loopback torrent endpoint. A video element cannot send headers, so the id in that URL is the capability: a random UUID that only the paired phone is told.
- **What needs the token.** Everything except the page, the media URL of a stream the phone was told, pairing, and `GET /__tandem/status`, which answers `paired: false` without one. No route sends CORS headers, so a page on another origin can neither read nor write, and a preflight is refused. Bodies are cut at 8 KiB before any handler runs, and a request whose `Host` is a name instead of an address is refused, which closes DNS rebinding; phones open the page by the computer's IP address.
- **Housekeeping.** The player asks for its stream's status once a second. A stream nobody has asked about for three minutes is stopped and its cache removed, so a phone that walks away does not keep a download running. At most four streams at once, two per phone; starts still in flight count towards those limits, and a start whose answer nobody collects is undone. A start cannot become a stream after the server was stopped or its phone was forgotten.
- **Phone side.** `src/native/index.ts` picks `computerServedAdapter()` when it finds the marker block. `src/native/computer.ts` holds the pairing state and a `TorrentEngine` that talks to `/__tandem`. The Sources sheet, Detail, the Player and the app's source policy ask `torrentsAvailable()` (through the hook `useTorrentsAvailable()`) instead of `caps.torrents`.

To pair:

1. On the computer, open Settings, "Use my computer", and switch "Let phones on this Wi-Fi use this computer" on. The pane shows the address, a QR code and the pairing code.
2. On the phone, open that address on the same Wi-Fi (`http://<computer-ip>:8988/`), or scan the code.
3. On the phone, open Settings, "Use my computer", type the six digits and tap Pair. The status line turns to "Paired".
4. Play a torrent source as on the desktop. "Forget this phone" on the phone, or "Forget all phones" on the computer, ends the pairing on both sides.

Without a pairing, torrent rows say "Pair your computer" and a tap says where to pair. When the computer stops answering they say "Computer not responding", a tap says "Your computer stopped responding. Check that Tandem is open on it.", and Settings offers "Try again". Direct and debrid sources never need the computer.

Mid-play, a computer that stops answering ends the stream with that sentence after three unanswered polls (a few seconds when the connection is refused, up to about sixteen when it hangs), and a forgotten phone is told "This phone is no longer paired with the computer." at once. In both cases the player stops asking.

Verified on 2026-12-15:

- `cargo test --lib` on Linux, 11 tests of which 10 are new in `computer.rs`. They cover the `pickFile` port against every case of `fileSelection.test.ts`, code generation and expiry, the rate limit, the pairing file (round trip, damage, a folder that does not exist yet, a write that cannot be made), the marker block, a phone ending its own pairing, and a full HTTP round trip against the real router on loopback: the page and its headers, hashed asset caching, status with and without a token, a refused stream without one, a refused preflight, wrong and right codes with lockout and single use, the refusals of a server without an engine, byte ranges through the LAN proxy, stream ownership and end of stream, and the hard limits: a named `Host`, an oversized body, a full phone list that never spends a code, and the places held by starts in flight. The Windows job runs the same tests.
- Vitest, 22 tests in `src/native/computer.test.ts`: pairing state, the token header, a phone that ends its own pairing, storage that refuses to keep the token, overlapping checks, offline and recovery, a stale token dropped, a wrong code, the device label, the marker block, start, status and stop against a fake computer with the sentences the player shows, giving up a start, timeouts and stalled bodies, and a stream lost mid-play to a silent computer or a forgotten phone.
- Playwright, WebKit and Chromium at 390×844, in `tests/computer.web.spec.ts`. `tests/computerFixture.ts` serves the real desktop bundle from `dist/` over plain HTTP with the marker and the same `/__tandem` routes. A phone pairs with the code after a wrong one is refused, keeps the pairing when the page is loaded again from the computer, sees the torrent row turn playable, plays the MP4 from `/__tandem/streams/{id}/media` while the computer is polled for status, and its stream is deleted when the player closes. Mid-play, a computer that stops answering ends the stream with its sentence and the player stops asking, the rows fall back to "Computer not responding", Settings says "Not responding" and "Try again" repairs it; a phone the computer forgot is told so and sends no token afterwards; and a direct source still plays without the computer. The HTTPS build never makes a `/__tandem` request: its "Use my computer" goes through the relay, which `tests/relay.web.spec.ts` covers.
- `tests/computer.desktop.spec.ts`, in the desktop Playwright suite, mounts the desktop pane with a stand-in server and runs the selectors and scripts of the Windows smoke check on every `pnpm shots`: a start that fails says so and leaves the switch off, the switch starts the server, the code shows and an expired one is withdrawn, a paired phone is listed with the day it paired, "New code" and "Forget all phones" act, the switch stops the server, and a launch with the switch on brings the server back.
- The Windows smoke job in CI drives the real pane on Windows: its switch starts the server, the pane's code pairs a phone over HTTP, "New code" and "Forget all phones" act, and the switch stops the server. Its result is in the CI run, not in this document.

Limits:

- The page, the token and the video travel in plain HTTP on the Wi-Fi. Anyone who can listen on that network can read the token and use the computer as that phone. That is the trust level of a password-protected home Wi-Fi; leave the switch off on a network you do not trust.
- Anyone on the Wi-Fi can open the page and use it unpaired, with their own account and direct sources. Nothing of the computer's is reachable without a pairing.
- One network only. Away from home goes through the relay, in the next section, with other limits.
- The browser suite reaches its fake computer over loopback, which browsers treat as a secure context. The private-address case is covered by the mixed content spike (page and MP4 over HTTP from `172.17.0.1`), not by the suite.
- Nothing in the installer opens the port. The first listen depends on the Windows Defender Firewall prompt. A computer with no IPv4 address of its own still serves, but the pane has no address to show for it.
- Headless WebKit on Linux decodes through GStreamer, and no real iPhone has run this yet.

## Away from home: through the relay

A phone that is not on the computer's Wi-Fi plays the computer's torrents from the HTTPS site, `tandem.axolet.com/web/`. The desktop app keeps one socket open to the Tandem relay and is an engine there; the phone pairs with the same six-digit code as on the Wi-Fi; the relay asks the computer for the file's bytes and serves them to the phone's video element over HTTPS. Every video byte crosses the relay, which is what playing away from home costs without a server at home.

How it works:

- **Relay.** `backend/server.mjs` in axoletlabs/tandem keeps its room sync as it was and gains the engine API under `/engine`. Its header comment is the protocol: the paths, the frames of the engine socket, the limits, and the reason behind each choice. The computer opens `wss://tandem.axolet.com/engine`; nginx passes that upgrade and `/engine/...` to the same server as the rooms. `node smoke.mjs` (rooms) and `node engine.test.mjs` (engines) run from `backend/`.
- **Identity.** The desktop app generates an engine id and a secret once and keeps them in `computer-engine.json`, next to `computer-pairing.json`. It proves the secret with every connection; the relay keeps only its hash, and nothing on disk. The hello carries the computer's relay-paired phones, by token hash, and the relay follows that list: a relay restart, or a phone unpaired while the computer was away, changes nothing for the phones that remain. A phone the relay forgets while the computer is away is left out of the computer's next hello and named again, so the computer forgets it too.
- **Pairing.** The pane's pairing code is registered with the relay and works once there as well. "New code" replaces it on both sides, and a code spent on the Wi-Fi is withdrawn from the relay. `POST /engine/pair { code, name }` answers `{ token, engine: { name } }`; `GET /engine/status` says whether the phone is paired and whether the computer is connected; `DELETE /engine/pair` forgets. Five wrong codes from one address lock pairing for a minute. A wrong code names no computer, so forty wrong codes from anywhere lock it for everyone for a minute.
- **Streams.** `POST /engine/streams` has the relay ask the computer with `stream.start`. The computer runs the two steps of `torrent_start` and picks the file with `pickFile`, as for the Wi-Fi, then answers with the size and type that its own media route reports. The phone gets `{ id, url, size, mime }`, with the url on the relay. `GET /engine/streams/{id}` once a second follows the stream and keeps it alive; a stream nobody reads, asks about or writes to for three minutes is stopped on the computer, as on the Wi-Fi.
- **Reading.** The player sends its bearer token for status and `DELETE /engine/streams/{id}`. The video element uses `GET` or `HEAD /engine/{streamToken}/media`. Its random 128-bit path token grants access to the file, including single byte ranges. A `stream.read` carries a read id, offset and length. The computer uses the same loopback `lan_media` proxy as on Wi-Fi. Each binary frame starts with the four-byte big-endian read id and carries up to 64 KiB of video. A `stream.end` error cuts the response.
- **Memory.** The relay requests 2 MiB chunks and prefetches the next chunk within a range. It reserves space before allocating each buffer. Loading and cached chunks share a 24 MiB budget across all streams, with four chunks (8 MiB) per stream. HTTP writes use views of those buffers in slices of up to 128 KiB and wait for drain. Up to 24 media responses can run at once, four per phone stream or 16 per room stream. Node buffers, WebSocket framing and socket queues also contribute to process memory. The 96 MiB old-space setting does not cap total resident memory.
- **Together.** A Windows host with the switch on sends `room.share` with the room code, magnet and file hints. The relay checks that the room and engine have the same client address, then asks the computer to start a stream owned by `room`. The host puts the `room.shared` URL into the optional `engineUrl` field of its state frames. Web guests can watch without pairing. The original torrent fields remain available to Android and Windows. A paused room keeps its stream until replacement, `room.unshare`, engine disconnect or room expiry (two minutes after losing the host). Anyone with the URL can read it until the stream ends. The relay does no transcoding, so the browser still needs to support the file.
- **Limits.** 4 streams per computer, 2 per phone and 8 per relay, starts in flight included; 16 phones per computer; bodies of 8 KiB; CORS for the origin `https://tandem.axolet.com` exactly, and no browser origin at all on the engine socket.
- **Desktop.** `src-tauri/src/computer/relay.rs` is the engine's half; `computer.rs` starts it with the switch and shares the pairing code and the table of streams with it. The pane names both ways in: "On this Wi-Fi" with the address and the QR code, and "Away from home" with "Through the Tandem relay" and "Connected" or "Not connected".
- **Web.** `src/native/relayEngine.ts` carries the contract of `computer.ts` over the relay's API; `src/native/computerLink.ts` holds what the two share. The HTTPS bundle has the relay transport only (`scripts/check-web-bundle.mjs` still fails it on `/__tandem`) and the page a computer serves has the Wi-Fi one only. A visitor with no token is unpaired without a request. `VITE_ENGINE_URL` at build time replaces the relay's address, for the browser suite.

To pair:

1. On the computer, open Settings, "Use my computer", and switch "Let phones use this computer" on. "Away from home" says "Connected" once the relay answered.
2. On the phone, anywhere, open `tandem.axolet.com/web/`, Settings, "Use my computer", type the six digits and tap Pair. The status turns to "Paired with <computer>".
3. Play a torrent source as on the desktop. "Forget this computer" on the phone, or "Forget all phones" on the computer, ends the pairing on both sides.

Without a pairing, torrent rows say "Pair your computer" and a tap says where to pair. When the relay answers but the computer is not connected, they say "Computer offline" and a tap says "Your computer is offline."; when the relay itself does not answer, they say "Computer not responding" with the Wi-Fi sentence. Mid-play, a computer that drops off the relay ends the stream with "Your computer is offline." at the next poll, and a relay that stops answering ends it with "Your computer stopped responding. Check that Tandem is open on it." after three unanswered polls. Direct and debrid sources never need the computer or the relay.

### When a browser opens a torrent

The Wi-Fi page, paired phones on the relay and a room’s web guests use the same file selection rules. A room starts with the host’s file index. If a torrent contains several titles and the source provides neither a valid index nor a unique exact filename or path, the computer asks the viewer to try another source. It never uses size to choose between titles.

The computer reads up to 256 KiB from the selected file over loopback. In an MP4, a `moov` box before `mdat` means fast start. If `mdat` comes first and leaves room for an index, the computer looks for alternate encodings in the same folder. It requires an exact match on the title and release year or season and episode (such as `S01E02` or `1x02`). Only the MP4, M4V or MOV extension and recognized trailing resolution and codec tags may differ. Parts, editions and other words stay in the comparison. The check relies on the filenames supplied by the torrent.

The computer checks up to three of the largest matching files in parallel within ten seconds. It skips samples, trailers and padding. It keeps the original whenever the name is ambiguous or no alternative has a confirmed fast start. The host keeps playing the original file. For an index at the end, the relay aligns its final chunk with the last 2 MiB the computer prioritizes so a seek to that index can complete while earlier pieces are still downloading.

The optional booleans `indexAtEnd` and `browserPlayable` travel in the start response, status and room share. Room updates carry them beside `engineUrl`, with `engineProgress` from 0 to 1 for a file with its index at the end. Until the video is ready the player shows the download percentage and “This file’s index sits at its end. Playback will start when the index is available.”

For Matroska (MKV) and WebM, the computer reads the EBML document type and checks the first 256 KiB for a Cues element directly inside the Segment. A SeekHead reference can point to Cues much later in the file. Only the actual element counts. If the probe finishes without finding Cues, the computer sets `indexAtEnd` so the relay prioritizes the tail and the player can explain the wait. The browser can start sooner if it already has enough data.

Chrome, Edge and Firefox can play Matroska when the browser and device support the container and its codecs. The player lets the video element try, even if the filename is misleading or the probe is inconclusive. When Safari on iOS cannot open Matroska, or any browser cannot decode the tracks, the player says “This file's format can't play in a browser. Try another source or open Tandem on desktop.” Only byte signatures confirming AVI, WMV/ASF, MPEG transport streams (TS, M2TS or MTS) or FLV trigger this message before playback is attempted.

Verification on the feature branches

- The relay’s loopback suites cover 39 room checks and 99 engine checks, including single-use codes, limits, repeated and out-of-order ranges, slow readers, idle expiry, room sharing and revocation.
- With an MP4 muxed without fast start, both Playwright Chromium and WebKit requested ranges near the end. Both waited at 0:00 when the fixture withheld the index and started when it arrived, even with the middle still unavailable. The actual Android Chrome guest played a Matroska file after the host finished downloading on Windows 0.1.6. Windows 0.1.7 wrongly refused that file before the browser could try it. The cause of the original delay remains unconfirmed.
- The browser suite remuxes H.264/AAC into Matroska with Cues at the end. Chromium checks playback on phone and desktop layouts and a guest opening the shared file. Linux WebKit can use GStreamer to play MKV, so one test disables its Matroska demuxer to exercise the video element’s real unsupported-source error. This leaves iPhone Safari behavior for device testing.
- Vitest covers the phone transport and room protocol. Playwright runs the built web app against local fixtures in WebKit and Chromium, including a guest receiving a shared stream after joining. Desktop Playwright covers the Settings pane and LAN rooms. Before running `pnpm shots`, run `node server.mjs` from the relay’s `backend/` directory on loopback port 8830 alongside `pnpm dev` on port 1420. The multi-window room tests direct all participants to this local server.
- Windows CI builds the app and installer, drives the Settings pane in the packaged webview and runs the Rust link test against a loopback WebSocket and the real Wi-Fi range proxy. The smoke test points the outbound link at a closed loopback port.

Limits:

- Every video byte crosses the relay: the computer's upload, the relay's line, and the phone's download. The relay serves at most 8 streams at once and reserves at most 24 MiB for video chunks.
- A stream ends when the computer's socket to the relay closes, after a relay deploy or a network change. The phone plays the source again.
- The relay sees the bytes and the magnets; it stores neither. Its log must stay free of them: nothing in `server.mjs` prints a request, and the media path holds a stream token, so nginx must not log request paths or query strings for `/engine/` (see the deploy checklist).
- Registration needs no account. The relay keeps at most 1024 computers and forgets the one that has been away longest when the table is full; a computer that is connected is never forgotten.
- The desktop app opens one outbound WebSocket to `tandem.axolet.com` on port 443 while the switch is on. Nothing in the installer changes the firewall for that, since outbound connections need no rule.
- The new selection and startup messages still need a Windows host and real Android Chrome and iPhone Safari guests through the production relay. Safari’s range requests and the Windows Firewall setup on a fresh home network also need device checks.

Deploying the relay (for whoever deploys anchit):

- The file is `/srv/tandem-relay/server.mjs`, the whole of `backend/server.mjs`; the unit `tandem-relay.service` needs no change beyond what it has (`--max-old-space-size=96` holds). `ENGINE_ORIGIN` defaults to `https://tandem.axolet.com`; `ENGINE_PUBLIC_ORIGIN` defaults to the same.
- nginx, in the `tandem` site, next to the existing `location = /relay`: pass `/engine` upgrades and all `/engine/` requests to `http://127.0.0.1:8830` with their paths intact. Use HTTP/1.1 and overwrite `X-Real-IP` on both routes and on the room proxy. Turn off proxy buffering, caching and access logs for engine routes. Cap bodies at 8 KiB. Allow 360 seconds for upstream reads to cover the five-minute start timeout. Check that error logs and upstream monitoring also omit URLs and query strings.

## Needs a real iPhone

Headless WebKit is not iOS Safari. Check these on a device with iOS 17.1 or later before calling the video work done:

1. Native HLS inline with AirPlay allowed, the Fullscreen button entering the system player, and what the custom controls do when it returns.
2. Autoplay: joining a room mid-film needs one tap on "Start viewing"; low power mode may need one for a solo title too.
3. The status bar in a Home Screen app with `black-translucent`: whether text sits under the clock on a Dynamic Island device.
4. Picture in Picture from a Home Screen app (WebKit bug 303885 says it fails; the control is hidden there until confirmed).
5. Header-gated HLS through `hls.js` on ManagedMediaSource, and whether it costs AirPlay.
6. Video and audio when the app goes to the background, and whether PiP or AirPlay keeps playing.
7. Bottom sheets with the keyboard open: the room code field and the addon search field must stay in view.
8. The left-edge back swipe next to the rail on an iPad, and Safari's back gesture through the app history.
9. HEVC and 4K HLS from a real debrid addon, and first load on cellular.
