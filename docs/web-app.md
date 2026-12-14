# Tandem web app

Status: first milestone built on `feat/web-app`, verified in headless WebKit and Chromium, not yet checked on a real iPhone.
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
- `pnpm test:web`: Play suite `tests/web.spec.ts` with `playwright.web.config.ts` against `dist-web/`. Browsers live in the ignored `.tool-cache/playwright` (`PLAYWRIGHT_BROWSERS_PATH=.tool-cache/playwright pnpm exec playwright install --with-deps chromium webkit`). The suite needs `ffmpeg` to cut the HLS fixture.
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

- Torrents never play in a browser. With the default addons a title only has torrents, so web users need a direct or debrid addon, or the Windows and Android apps.
- A `<video>` element cannot send custom headers. Header-gated MP4 links are unavailable on web; header-gated HLS plays only where `hls.js` can run.
- Safari on iPhone plays H.264/AAC and HEVC in MP4 and HLS, not MKV, AC-3 or DTS. The player reports "This file's format can't play in a browser."
- iPhone has no element fullscreen: the Fullscreen button uses the system player, which replaces the custom controls. AirPlay has no in-app picker; use Control Center.
- Hosting rooms needs the Windows or Android app.
- CI only runs on pushes to `main` and on dispatch, so the web job gives no signal on a pull request until that trigger changes.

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
