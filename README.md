# Tandem for desktop

Tandem for Windows, built with Tauri, React and TypeScript: Stremio catalogs, sources and library, plus watch-together rooms over LAN or the relay. The Android app is the reference for behaviour and design.

Status: early build, nothing is released yet.

MIT licensed, will be open sourced.

## Browser development

With Node.js 22.13 or later and pnpm, run `pnpm install --frozen-lockfile` and `pnpm dev`. Vite serves Tandem at `http://127.0.0.1:1420`.

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the frontend checks. With Vite running and Google Chrome installed, `pnpm shots` captures the app at 1280×800 and 1440×900 in `captures/`.

## Windows video runtime

The Windows x64 CI installer includes an LGPL build of libmpv and FFmpeg. The installed `lib` folder contains the licence notices, build information, and a link to the corresponding source. A local x64 installer can include the same runtime by running `pwsh -File src-tauri/prepare-libmpv.ps1` before the Tauri build and passing `--config src-tauri/tauri.libmpv-x64.conf.json` to the build. [Corresponding source](https://github.com/peschuster/libmpv-build/releases/download/build-20261004-3/libmpv-e470f8986e-windows-x64-sources.tar.gz)

To use a different LGPL build for your architecture, replace `lib/libmpv-2.dll` beside Tandem's executable or set `TANDEM_LIBMPV_PATH` to the DLL's absolute path. Tandem uses the WebView player when the DLL is unavailable.

## Check Android interoperability

- Host in Tandem on Windows. Open its HTTPS invite on Android, confirm both members appear, then play, pause and seek a direct stream. The Android guest should follow the host.
- Swap roles. Join the Android room in Tandem with its code or invite, and confirm the desktop guest follows playback and can request play or pause.
- Repeat over the relay and over the local network with both devices on the same network. Confirm the guest view keeps the room code, share controls and source picker hidden.
- In a LAN room, have Windows host a direct HTTP video and seek from the host. The Android guest should follow using the Windows media share. Use HTTPS for HLS playlists shared in a room.
