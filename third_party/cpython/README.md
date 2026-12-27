# CPython's library

Files of `Lib/` from CPython 3.13.18 (https://github.com/python/cpython/tree/v3.13.18/Lib), unchanged, under the
[PSF License](LICENSE). The Python frontend compiles them into the programs that import them
(`src/frontend/python/README.md`). After a change here run `pnpm run build:python-library`.

`interpreter.wasm` and `interpreter-library.json.br` are CPython 3.14.6 with its interpreter and its `Lib/`, under the
[license of that version](interpreter.LICENSE), with zlib, bzip2 and parts of libffi. `scripts/cpython-interpreter/build.sh` makes them.
