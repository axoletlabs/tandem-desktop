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
- **Telemetry.** Batches can report `platform: "web"` with browser-derived device facts (no GPU query). The sender is off until the endpoint accepts `web` and answers the CORS preflight; build with `VITE_WEB_TELEMETRY=1` to enable it.

## Commands

- `pnpm build:web`: typecheck, build `dist-web/`, scan the bundle.
- `pnpm test:web`: Play suite `tests/web.spec.ts` with `playwright.web.config.ts` against `dist-web/`. Browsers live in the ignored `.tool-cache/playwright` (`PLAYWRIGHT_BROWSERS_PATH=.tool-cache/playwright pnpm exec playwright install --with-deps chromium webkit`). The suite needs `ffmpeg` to cut the HLS fixture.
- `node scripts/serve-web-preview.mjs --port 4178`: serve a build at `http://127.0.0.1:4178/web/` with the production cache headers.

## Verified

Playwright projects: WebKit at 390×844 and 932×430 (iPhone user agent, touch, 3x), WebKit at 834×1112 (iPad), Chromium at 390×844 and 1440×900. Each runs browse, search, detail, the Sources sheet, MP4 and HLS playback, the guest-only Together screen with a torrent room, and the manifest and icon checks. Chromium also covers the offline shell and the update banner; WebKit covers reduced motion. Every run asserts zero horizontal overflow, zero console errors and a layout shift below 0.01.

## Limits

- Torrents never play in a browser. With the default addons a title only has torrents, so web users need a direct or debrid addon, or the Windows and Android apps.
- A `<video>` element cannot send custom headers. Header-gated MP4 links are unavailable on web; header-gated HLS plays only where `hls.js` can run.
- Safari on iPhone plays H.264/AAC and HEVC in MP4 and HLS, not MKV, AC-3 or DTS. The player reports "This file's format can't play in a browser."
- iPhone has no element fullscreen: the Fullscreen button uses the system player, which replaces the custom controls. AirPlay has no in-app picker; use Control Center.
- Hosting rooms needs the Windows or Android app.
