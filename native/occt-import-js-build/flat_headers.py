"""Puts every OpenCascade header of the modules in CMakeLists.txt into one folder, src/occt-inc.

The stock build passes some 300 include folders, and the compiler looks through them for every #include, which on
Windows takes far longer than compiling. Header names are unique across OpenCascade, so one folder is enough.
"""

import re
import shutil
import sys
from pathlib import Path

SRC = Path(__file__).parent / "src"
OUT = SRC / "occt-inc"
NO_PCH = ["BinTools/BinTools_ShapeReader.cxx"]
MARK = "target_include_directories (OcctImportJS PUBLIC\t${OcctIncludeDirs})"

cmake = SRC / "CMakeLists.txt"
text = cmake.read_text(encoding="utf-8")
OUT.mkdir(exist_ok=True)
seen = {}
for module in re.findall(r"^AddOcctModule \((\w+)\)", text, re.M):
    folder = SRC / "occt" / "src" / module
    if not folder.is_dir():  # the list names a few modules this OpenCascade version does not have
        continue
    for file in folder.iterdir():
        if file.suffix not in (".hxx", ".lxx", ".gxx", ".pxx", ".h"):
            continue
        if file.name in seen:
            sys.exit(f"two headers are called {file.name}: {seen[file.name]} and {module}")
        seen[file.name] = module
        target = OUT / file.name
        if not target.exists() or target.stat().st_mtime < file.stat().st_mtime:
            shutil.copy2(file, target)
if MARK in text:
    cmake.write_text(text.replace(MARK, "target_include_directories (OcctImportJS PUBLIC occt-inc)"), encoding="utf-8", newline="\n")
elif "PUBLIC occt-inc" not in text:
    sys.exit("CMakeLists.txt: the include folders are not where they were")
text = cmake.read_text(encoding="utf-8")
if "target_precompile_headers" not in text:
    shutil.copy2(Path(__file__).parent / "modeller" / "common_pch.hxx", SRC / "common_pch.hxx")
    text += '\ntarget_precompile_headers (OcctImportJS PRIVATE "$<$<COMPILE_LANGUAGE:CXX>:${CMAKE_CURRENT_SOURCE_DIR}/common_pch.hxx>")\n'
    # These depend on the order in which they read their headers.
    for name in NO_PCH:
        text += f"set_source_files_properties (occt/src/{name} PROPERTIES SKIP_PRECOMPILE_HEADERS ON)\n"
    cmake.write_text(text, encoding="utf-8", newline="\n")
print(f"{len(seen)} headers in {OUT.name}")
