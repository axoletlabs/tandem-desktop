# Tandem for desktop

Tandem for Windows, built with Tauri, React and TypeScript: Stremio catalogs, sources and library, plus watch-together rooms over LAN or the relay. The Android app is the reference for behaviour and design.

Status: early build, nothing is released yet.

MIT licensed, will be open sourced.

## Browser development

With Node.js 22.12 or later and pnpm, run `pnpm install --frozen-lockfile` and `pnpm dev`. Vite serves Tandem at `http://127.0.0.1:1420`.

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the frontend checks. With Vite running and Google Chrome installed, `pnpm shots` captures the app at 1280×800 and 1440×900 in `captures/`.

## Windows video runtime

For native video, place a matching-architecture LGPL build of `libmpv-2.dll` beside Tandem's executable or set `TANDEM_LIBMPV_PATH` to the DLL's absolute path. Builds from source must exclude GPL-only files and dependencies. See the [mpv copyright notice](src-tauri/vendor/libmpv/COPYRIGHT). Tandem uses the WebView player when the DLL is unavailable.

## Check Android interoperability

- Host in Tandem on Windows. Open its HTTPS invite on Android, confirm both members appear, then play, pause and seek a direct stream. The Android guest should follow the host.
- Swap roles. Join the Android room in Tandem with its code or invite, and confirm the desktop guest follows playback and can request play or pause.
- Repeat over the relay and over the local network with both devices on the same network. Confirm the guest view keeps the room code, share controls and source picker hidden.
