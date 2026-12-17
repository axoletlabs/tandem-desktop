# Tandem for desktop

Browse, play and watch together, on Windows.

Tandem for Windows, built with Tauri, React and TypeScript: Stremio catalogs, sources and library, plus watch-together rooms over LAN or the relay. The Android app is the reference for behaviour and design.

[Download for Windows x64](https://tandem.axolet.com/desktop/index.html). Tandem checks for signed updates when idle. Open Settings → Updates to check manually or restart after the download.

## What it does

- Discover browses catalogs from the Stremio addons you add.
- Sources ranks the available streams for a title and plays them without a separate torrent app.
- Library keeps what you save.
- Together hosts watch-together rooms on your local network or through the Tandem relay, and joins rooms started on Android.
- Addons manages the Stremio addons Tandem uses.

## Quick start

1. Download the Windows x64 installer from [tandem.axolet.com/desktop](https://tandem.axolet.com/desktop/index.html).
2. Run it. The installer is per-user, so no administrator rights are needed.
3. Add your Stremio addons under Addons, or open a Together invite from a friend.

## Addons and sources

Catalogs and streams come from the Stremio addons you choose to add. Tandem is a client: it hosts and provides no media of its own, and what you add and play is up to you.

## What the app sends

The Windows app sends an installation UUID, app version, Windows version, architecture, GPU model when available, screen size, display density and language to Tandem. Events count opens, seconds playing, starts and finishes by movie or series, and room duration by role. The app excludes titles, links, room codes, account details and file paths. Offline events stay in a capped queue in the app profile until delivery.

## Security

Report a suspected vulnerability privately: Security tab, then Report a vulnerability. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

## Publish a Windows release

Keep the versions in package.json, src-tauri/Cargo.toml and src-tauri/tauri.conf.json in sync. Push a matching stable tag such as `v0.1.2`. Windows CI uploads the per-user NSIS installer, its version-bound signature and latest.json to the relay inbox. On the publish host with Python 3 and cryptography, run `python3 scripts/publish-desktop.py <installer> <signature> <manifest>` with the three matching inbox paths. The script verifies the embedded public key against the signature, refuses rollbacks, and replaces the feed last.

## Browser development

With Node.js 22.13 or later and pnpm, run `pnpm install --frozen-lockfile` and `pnpm dev`. Vite serves Tandem at `http://127.0.0.1:1420`.

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the frontend checks. With Vite running and Google Chrome installed, `pnpm shots` captures the app at 1280×800, 1440×900 and 1920×1080 in `captures/`.

## Web app

`pnpm build:web` builds the static web app into `dist-web/` from the same React code, served under `/web/`. The bundle contains no Tauri or Rust code; `scripts/check-web-bundle.mjs` fails the build if any desktop command or package name appears in it.

- Phones below 600px get the Android layout with the bottom tab bar, tablets and landscape phones the Android rail, and windows of 840px and above the desktop sidebar. The thresholds mirror `AdaptiveLayout.kt`.
- Playback is direct HTTP(S), HLS (native on Safari, hls.js elsewhere) and debrid links that arrive as direct URLs. Torrent rows play through a paired computer running the desktop app ("Use my computer", on the same Wi-Fi or anywhere through the Tandem relay) and are marked "Pair your computer" until one is paired.
- Together joins rooms as a guest from `web/#/join/CODE` or `?code=CODE`. Hosting needs the Windows or Android app.
- `pnpm test:web` runs the WebKit and Chromium suite in `tests/web.spec.ts` against `dist-web/`. Install the browsers into the ignored tool cache first: `PLAYWRIGHT_BROWSERS_PATH=.tool-cache/playwright pnpm exec playwright install --with-deps chromium webkit`.
- `node scripts/serve-web-preview.mjs --port 4178` serves a build at `http://127.0.0.1:4178/web/` with gzip and the production cache headers.
- Web telemetry is off until the events endpoint accepts `platform: "web"` and answers the CORS preflight. Set `VITE_WEB_TELEMETRY=1` at build time to turn it on.

`docs/web-app.md` lists what is verified, the measured sizes and what still needs a real iPhone.

## Windows video runtime

The Windows x64 CI installer includes an LGPL build of libmpv and FFmpeg. The installed `lib` folder contains the licence notices, build information, and a link to the corresponding source. A local x64 installer can include the same runtime by running `pwsh -File src-tauri/prepare-libmpv.ps1` before the Tauri build and passing `--config src-tauri/tauri.libmpv-x64.conf.json` to the build. [Corresponding source](https://github.com/peschuster/libmpv-build/releases/download/build-20261004-3/libmpv-e470f8986e-windows-x64-sources.tar.gz)

To use a different LGPL build for your architecture, replace `lib/libmpv-2.dll` beside Tandem's executable or set `TANDEM_LIBMPV_PATH` to the DLL's absolute path. Tandem uses the WebView player when the DLL is unavailable.

## Check Android interoperability

- Host in Tandem on Windows. Open its HTTPS invite on Android, confirm both members appear, then play, pause and seek a direct stream. The Android guest should follow the host.
- Swap roles. Join the Android room in Tandem with its code or invite, and confirm the desktop guest follows playback and can request play or pause.
- Repeat over the relay and over the local network with both devices on the same network. Confirm the guest view keeps the room code, share controls and source picker hidden.
- In a LAN room, have Windows host a direct HTTP video and seek from the host. The Android guest should follow using the Windows media share. Use HTTPS for HLS playlists shared in a room.
