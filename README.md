# Tandem for desktop

Tandem for Windows, built with Tauri, React and TypeScript: Stremio catalogs, sources and library, plus watch-together rooms over LAN or the relay. The Android app is the reference for behaviour and design.

Status: early build, nothing is released yet.

MIT licensed, will be open sourced.

## Browser development

With Node.js 22.12 or later and pnpm, run `pnpm install --frozen-lockfile` and `pnpm dev`. Vite serves Tandem at `http://127.0.0.1:1420`.

Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the frontend checks. With Vite running and Google Chrome installed, `pnpm shots` captures the app at 1280×800 and 1440×900 in `captures/`.
