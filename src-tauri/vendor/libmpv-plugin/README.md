# Vendored libmpv reference

This directory keeps the relevant MPL-2.0 parts of
[nini22P/tauri-plugin-libmpv](https://github.com/nini22P/tauri-plugin-libmpv)
as a reference for Tandem's native mpv bridge.

- Upstream commit: `5da4e044c276245dcfd8a279310e5106394a0679` (2025-11-24)
- Upstream license: Mozilla Public License 2.0, see `LICENSE`
- Vendored files: `src/desktop.rs`, `src/models.rs`, `src/utils.rs`

The vendored files are not compiled and are not part of Tandem's crate tree.
They document the `wid` embedding path and the conversion from Tauri's native
window handle to mpv's window id.

Tandem calls libmpv through the Rust `libmpv2` crate. The Windows build
delay-loads the LGPL `libmpv-2.dll` runtime. See the [libmpv
license](../libmpv/LICENSE) and [copyright notice](../libmpv/COPYRIGHT).
