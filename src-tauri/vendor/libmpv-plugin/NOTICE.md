# Notice

The files under `src/` are unmodified copies from
[nini22P/tauri-plugin-libmpv](https://github.com/nini22P/tauri-plugin-libmpv),
commit `5da4e044c276245dcfd8a279310e5106394a0679`, licensed under the Mozilla
Public License 2.0. A copy of that license is in `LICENSE`.

Tandem's own implementation is in `src-tauri/src/mpv.rs`. It was written against
the public libmpv client API and uses the vendored code only as a reference for
the Windows `wid` embedding model. No upstream binary, wrapper DLL, or release
artifact is included in this repository.
