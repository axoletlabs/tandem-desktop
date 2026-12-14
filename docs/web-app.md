# Tandem web app

Status: first milestone built on `feat/web-app`, verified in headless WebKit and Chromium, not yet checked on a real iPhone. "Use my computer" was added on 2026-12-15, see below.
Date: 2026-12-14.
Plan: `docs/web-platform-plan.md` on `research/web-platform`.

The web app is the same React code as the Windows app, built as a static site with `pnpm build:web` and served under `/web/`. It is a responsive PWA: phones get the Android layout, tablets and desktops keep the desktop layout.

## What is built

- **Build target.** `vite build --mode web` resolves `src/native/index.ts` to `src/native/web.ts` through a Vite alias, so `@tauri-apps/*`, mpv, the updater and the LAN room transport never enter the bundle. `scripts/check-web-bundle.mjs` fails the build when a desktop package name or command appears in `dist-web/`, and when a service worker precache entry is missing.
- **Capabilities.** `NativeAdapter.capabilities` (see `src/native/types.ts`) is what screens read: `torrents`, `lanRooms`, `hostRooms`, `mpv`, `nativeHls`, `mse`, fullscreen and picture in picture support. Web reports no torrents, no LAN rooms and no hosting.
- **Browse.** Discover, Search, Detail and Sources work from direct addon fetches. A third-party addon without CORS headers fails with "This addon does not allow browser access. Add it in the desktop or Android app."
- **Playback.** Direct HTTP(S) files, HLS (native on Safari with AirPlay allowed, `hls.js` on Chromium and Firefox) and debrid links that arrive as direct URLs. Torrent rows stay listed, disabled, with a "Needs desktop app" tag. A title with only torrents or header-gated files shows a note on Detail and in Sources. Web never downloads a video into a blob.
- **Shells.** `src/ui/shell/tandemLayout.ts` ports `AdaptiveLayout.kt`: below 600 the Android tab bar (49px plus the safe area), 600 to 839 and short landscape windows the 84px rail, 840 and above the desktop sidebar. `useTandemLayout` sets `data-shell`, `data-nav`, `data-short` and `data-two-panes` on the root before the first paint. Sheets are bottom sheets on phones with a drag handle, centered on portrait tablets and trailing panels in landscape.
- **Together.** Guests join from `web/#/join/CODE`, `#together?code=CODE` or `?code=CODE`. Hosting is off; the lobby says so. A host playing a torrent produces "The host is playing a torrent. Browsers can't join this source." Blocked autoplay shows "Start viewing".
- **PWA.** `viteWebPwa.ts` emits `manifest.webmanifest`, icons (192, 512, maskable 512, Apple 180), `offline.html` and `sw.js`. The worker is network-first for navigation with an offline fallback, cache-first for hashed assets, and never touches media, range requests or other origins. A new build waits until the user taps Reload, and never reloads during playback or a room.
- **Fonts.** The web build loads Latin subsets of Inter (`src/ui/assets/fonts-latin`, about 31 kB each, regenerated with `python3 scripts/subset-inter.py`) and falls back to the full files by `unicode-range` when a title needs another script. The desktop app keeps the full files only.
- **Telemetry.** Batches can report `platform: "web"` with browser-derived device facts (no GPU query). The sender is off until the endpoint accepts `web` and answers the CORS preflight; build with `VITE_WEB_TELEMETRY=1` to enable it.

## Commands

- `pnpm build:web`: typecheck, build `dist-web/`, scan the bundle.
- `pnpm test:web`: build `dist/` and `dist-web/`, then play `tests/web.spec.ts` and `tests/computer.web.spec.ts` with `playwright.web.config.ts`. Browsers live in the ignored `.tool-cache/playwright` (`PLAYWRIGHT_BROWSERS_PATH=.tool-cache/playwright pnpm exec playwright install --with-deps chromium webkit`). The suite needs `ffmpeg` to cut the HLS fixture.
- `cargo test --manifest-path src-tauri/Cargo.toml --lib`: the Rust unit tests, among them the "Use my computer" server.
- `node scripts/serve-web-preview.mjs --port 4178`: serve a build at `http://127.0.0.1:4178/web/` with the production cache headers.

## Verified

Playwright projects: WebKit at 390×844 and 932×430 (iPhone user agent, touch, 3x), WebKit at 834×1112 (iPad), Chromium at 390×844 and 1440×900. The suite needs `ffmpeg` for the HLS fixture.

- Every project opens Discover, waits for a late second catalog, checks the shell kind, asserts zero horizontal overflow and a layout shift below 0.01, searches, opens a detail, checks the Sources sheet (torrent and header-gated rows carry `aria-disabled` and the "Needs desktop app" tag), plays an MP4 and then an HLS playlist (native URL on WebKit, `blob:` MediaSource on Chromium), and reports zero console errors.
- Every project joins a mocked relay room from `#/join/CODE` without host controls and sees the torrent message.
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

- Torrents never play from the HTTPS site. With the default addons a title only has torrents, so web users need a direct or debrid addon, the Windows and Android apps, or "Use my computer" below on a phone that is on the same Wi-Fi as a computer running the desktop app.
- A `<video>` element cannot send custom headers. Header-gated MP4 links are unavailable on web; header-gated HLS plays only where `hls.js` can run.
- Safari on iPhone plays H.264/AAC and HEVC in MP4 and HLS, not MKV, AC-3 or DTS. The player reports "This file's format can't play in a browser."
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

A phone on the same Wi-Fi can play torrents through the Tandem desktop app. The computer serves the page itself over plain HTTP, because of the mixed content result above, so the page and the video share one origin. The HTTPS site at `tandem.axolet.com/web/` is unchanged: no torrents, and no "Use my computer" in Settings.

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
- Playwright, WebKit and Chromium at 390×844, in `tests/computer.web.spec.ts`. `tests/computerFixture.ts` serves the real desktop bundle from `dist/` over plain HTTP with the marker and the same `/__tandem` routes. A phone pairs with the code after a wrong one is refused, keeps the pairing when the page is loaded again from the computer, sees the torrent row turn playable, plays the MP4 from `/__tandem/streams/{id}/media` while the computer is polled for status, and its stream is deleted when the player closes. Mid-play, a computer that stops answering ends the stream with its sentence and the player stops asking, the rows fall back to "Computer not responding", Settings says "Not responding" and "Try again" repairs it; a phone the computer forgot is told so and sends no token afterwards; and a direct source still plays without the computer. The HTTPS build has no "Use my computer" category.
- `tests/computer.desktop.spec.ts`, in the desktop Playwright suite, mounts the desktop pane with a stand-in server and runs the selectors and scripts of the Windows smoke check on every `pnpm shots`: a start that fails says so and leaves the switch off, the switch starts the server, the code shows and an expired one is withdrawn, a paired phone is listed with the day it paired, "New code" and "Forget all phones" act, the switch stops the server, and a launch with the switch on brings the server back.
- The Windows smoke job in CI drives the real pane on Windows: its switch starts the server, the pane's code pairs a phone over HTTP, "New code" and "Forget all phones" act, and the switch stops the server. Its result is in the CI run, not in this document.

Limits:

- The page, the token and the video travel in plain HTTP on the Wi-Fi. Anyone who can listen on that network can read the token and use the computer as that phone. That is the trust level of a password-protected home Wi-Fi; leave the switch off on a network you do not trust.
- Anyone on the Wi-Fi can open the page and use it unpaired, with their own account and direct sources. Nothing of the computer's is reachable without a pairing.
- One network only. Away from home through the relay is not part of this.
- The browser suite reaches its fake computer over loopback, which browsers treat as a secure context. The private-address case is covered by the mixed content spike (page and MP4 over HTTP from `172.17.0.1`), not by the suite.
- Nothing in the installer opens the port. The first listen depends on the Windows Defender Firewall prompt. A computer with no IPv4 address of its own still serves, but the pane has no address to show for it.
- Headless WebKit on Linux decodes through GStreamer, and no real iPhone has run this yet.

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
