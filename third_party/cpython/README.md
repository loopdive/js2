# CPython's library

Files of `Lib/` from CPython 3.13.18 (https://github.com/python/cpython/tree/v3.13.18/Lib), unchanged, under the
[PSF License](LICENSE). The Python frontend compiles them into the programs that import them
(`src/frontend/python/README.md`). After a change here run `pnpm run build:python-library`.

`objects.wasm` and `integers.wasm` are another part: CPython 3.14.6's objects, and its integers alone, compiled from its C source by `scripts/cpython-objects/build.sh`,
under the [license of that version](objects.LICENSE).

`interpreter.wasm` and `interpreter-library.json.br` are CPython 3.14.6 with its interpreter and its `Lib/`, under the
[license of that version](interpreter.LICENSE), with [SQLite 3.55.0](https://www.sqlite.org/releaselog/3_55_0.html),
[liblzma from XZ Utils 5.8.4](https://github.com/tukaani-project/xz/releases/tag/v5.8.4),
[Zstandard 1.5.7](https://github.com/facebook/zstd/releases/tag/v1.5.7),
[libcrypto and libssl from OpenSSL 3.5.7](https://github.com/openssl/openssl/releases/tag/openssl-3.5.7), zlib, bzip2 and parts of libffi.
The packed library includes the Python project's [tzdata 2026.6](https://pypi.org/project/tzdata/2026.6/)
with the wheel's license files in `tzdata-2026.6.dist-info/licenses/`.
`scripts/cpython-interpreter/build.sh` makes these files.
