# ipt-reader

Opens Autodesk Inventor parts: `.ipt` bytes in, STEP text out, as one WebAssembly module. The reading and writing are
[cadmpeg](https://github.com/cadmpeg/cadmpeg)'s (Apache-2.0, pinned to 0.7.17, commit `1fed334`); `src/lib.rs` is the
doorway. The model worker (`apps/web/src/model3d/iptReader.ts`) feeds the STEP to OpenCascade.

It also leaves out construction surfaces: when a part has solids, its surface bodies are dropped and counted
(`hidden_surfaces`). A part made only of surfaces keeps them.

A second function, `assembly`, takes the bytes of an `.iam` and lists its components as JSON: the path saved for each file, its name,
whether it is hidden, and its placement (4 x 4, millimetres). Suppressed components are left out. Finding and reading
the parts is the app's job (`apps/web/src/model3d/iamModel.ts`).

## Rebuild (Windows)

```powershell
rustup toolchain install 1.97.0 --target wasm32-unknown-unknown
native/ipt-reader/build.ps1      # about 10 minutes the first time; writes apps/web/vendor/ipt-reader/
```

The script fetches cadmpeg into `cadmpeg/` (ignored by git) and applies `wasm-no-threads.patch`: cadmpeg hashes streams
over 8 MB on a second thread, which a plain wasm module does not have, so it aborted on large parts.

The module is 37 MB, 7 MB gzipped. The gzipped file is what is committed and shipped, named `.bin` so that no server
decompresses it on the way.

## Check after a rebuild

Parts are other people's files and are not committed; `docs/inventor-3d-notes.md` names the public ones used and the
volumes to expect. Open at least one part with construction surfaces, one with several solids and one with none.
`apps/web/src/model3d/iptReader.test.ts` covers damaged files.
