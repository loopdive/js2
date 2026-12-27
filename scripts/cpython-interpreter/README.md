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
| `calls.s` | calls a function of a package with as many arguments as it takes |
| `library.mjs` | packs `Lib/` |
| `extension.sh` | builds a package with parts in C |
| `extension-settings.py` | tells the package's build what it builds for |

After a change of compiler flags delete `interpreter/` in the work folder, or old object files stay in.

## Packages with parts in C

`extension.sh <work folder> regex==2026.12.28 <folder>` builds a package from its source at PyPI for the interpreter, once
`build.sh` has run, and unpacks it into the folder. js2 takes it from there (`scripts/run-python.mts --packages <folder>`).
A part is a [shared library](https://github.com/WebAssembly/tool-conventions/blob/main/DynamicLinking.md) under CPython's
name for it, such as `_regex.cpython-314-wasm32-wasi.so`. Python's functions and the C library come from the interpreter,
which exports them for this. Not yet: C++, and packages whose build runs or needs more than a C compiler.
