# Tandem for desktop

Browse, play and watch together, on Windows and in the browser.

Tandem for Windows is built with Tauri, React and TypeScript: Stremio catalogs, sources and
library, plus watch-together rooms over LAN or the relay. The Android app is the reference for
behaviour and design.

[Download for Windows x64](https://tandem.axolet.com/desktop/index.html). The installer is
per-user, so no administrator rights are needed. Tandem checks for signed updates when idle; open
Settings → Updates to check manually or to restart after a download.

## What it does

- Discover browses catalogs from the Stremio addons you add.
- Sources ranks the available streams for a title and plays them without a separate torrent app.
- Library keeps what you save.
- Together hosts watch-together rooms on your local network or through the Tandem relay, and joins rooms started on Android.
- Addons manages the Stremio addons Tandem uses.

## Addons and sources

Catalogs and streams come from the Stremio addons you choose to add. Tandem is a client: it hosts
and provides no media of its own, and what you add and play is up to you.

## On the web

The same app runs at [tandem.axolet.com/web](https://tandem.axolet.com/web/) as an installable
web app built for phones first: the Android layout on a phone, the desktop layout on wider
screens. A browser plays direct, HLS and debrid links and joins watch-together rooms as a guest.
Torrent rows play through a computer running Tandem for Windows that you pair once ("Use my
computer", on the same Wi-Fi or anywhere through the Tandem relay). Hosting a room needs the
Windows or Android app.

## What the app sends

The Windows app sends an installation UUID, app version, Windows version, architecture, GPU model when available, screen size, display density and language to Tandem. Events count opens, seconds playing, starts and finishes by movie or series, and room duration by role. The app excludes titles, links, room codes, account details and file paths. Offline events stay in a capped queue in the app profile until delivery.

## Security

Report a suspected vulnerability privately: open the Security tab of this repository and choose
Report a vulnerability. Include the Tandem version (Settings shows it), the Windows version, the
steps to reproduce, and what someone could gain from the problem. In scope are the Windows app,
its installer, its update checks and the Together room protocol; content that third-party Stremio
addons list is not.

## License

MIT. See [LICENSE](LICENSE). The Windows x64 installer includes an LGPL build of libmpv and
FFmpeg; the installed `lib` folder holds the licence notices, the build information and a link to
the corresponding source.

## Building from source

With Node.js 22.13 or later and pnpm, run `pnpm install --frozen-lockfile` and `pnpm dev`. Vite
serves Tandem at `http://127.0.0.1:1420`.

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the frontend checks. With
Vite running and Google Chrome installed, `pnpm shots` captures the app at 1280×800, 1440×900 and
1920×1080 in `captures/`.

A local x64 installer can include the same libmpv runtime by running `pwsh -File
src-tauri/prepare-libmpv.ps1` before the Tauri build and passing `--config
src-tauri/tauri.libmpv-x64.conf.json` to the build
([corresponding source](https://github.com/peschuster/libmpv-build/releases/download/build-20261004-3/libmpv-e470f8986e-windows-x64-sources.tar.gz)).
To use a different LGPL build for your architecture, replace `lib/libmpv-2.dll` beside Tandem's
executable or set `TANDEM_LIBMPV_PATH` to the DLL's absolute path. Tandem uses the WebView player
when the DLL is unavailable.

### Web app

`pnpm build:web` builds the static web app into `dist-web/` from the same React code, served
under `/web/`. The bundle contains no Tauri or Rust code; `scripts/check-web-bundle.mjs` fails the
build if any desktop command or package name appears in it.

`pnpm test:web` runs the WebKit and Chromium suite in `tests/web.spec.ts` against `dist-web/`.
Install the browsers into the ignored tool cache first:
`PLAYWRIGHT_BROWSERS_PATH=.tool-cache/playwright pnpm exec playwright install --with-deps chromium webkit`.
