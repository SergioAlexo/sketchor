"""Copies the built module into the app's vendor folder.

- OpenCascade's messages name its source files with the full path of the folder it was built in, which is nobody's business:
  the folder's name is overwritten in place (the length must stay the same, or the module would be damaged).
- The glue is UMD (module.exports / global). Vite only pre-bundles CommonJS from node_modules, so it gets a real ES module: in
  module scope neither `exports` nor `define` exist, the UMD tail is skipped, and the factory is left for the default export.
"""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parents[1] / "apps" / "web" / "vendor" / "occt-import-js"
RELEASE = HERE / "build" / "Release"

wasm = (RELEASE / "occt-import-js.wasm").read_bytes()
for folder in {HERE.as_posix(), str(HERE)}:
    name = folder.encode()
    wasm = wasm.replace(name, b"." + b"/" * (len(name) - 1))
if HERE.parents[2].name.encode() + b"/" in wasm or str(Path.home().name).encode() + b"/" in wasm:
    sys.exit("the module still names a local folder")
glue = (RELEASE / "occt-import-js.js").read_text(encoding="utf-8").rstrip() + "\nexport default occtimportjs;\n"
OUT.mkdir(parents=True, exist_ok=True)
(OUT / "occt-import-js.wasm").write_bytes(wasm)
(OUT / "occt-import-js.mjs").write_text(glue, encoding="utf-8", newline="\n")
print(f"{len(wasm)} bytes in {OUT}")
