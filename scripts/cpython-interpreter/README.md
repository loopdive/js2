# CPython with its interpreter

`build.sh <work folder>` writes `third_party/cpython/interpreter.wasm` and `interpreter-library.json.br`. It downloads the
sources of CPython 3.14.6, zlib, bzip2 and libffi and the wasi-sdk into the work folder, needs `python3.14` on the PATH and
Node, and takes a few minutes with 4 cores (seconds the second time). What for:
[ADR-0026](../../docs/adr/0026-interpreter-for-python-that-does-not-compile.md).

| File | |
| --- | --- |
| `program.c` | what the compiler and the program's host call |
| `files.c` | WASI inside of the module: files in memory, what is printed, time and random bits |
| `foreign-calls.c` | what `_ctypes` asks of the system and of libffi |
| `library.mjs` | packs `Lib/` |

After a change of compiler flags delete `interpreter/` in the work folder, or old object files stay in.
