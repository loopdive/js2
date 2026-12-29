#!/usr/bin/env bash
# Usage: build.sh <work folder> [--test-modules]. See README.md for the two output locations.
set -euo pipefail
if [[ $# != 1 && ( $# != 2 || ${2-} != --test-modules ) ]]; then
  echo "Usage: build.sh <work folder> [--test-modules]" >&2
  exit 2
fi
PYTHON=3.14.6
SDK=29
ZLIB=1.3.1
BZIP2=1.0.8
LIBFFI=3.5.2
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"
work=$(cd "$1" && pwd -P)
out=$here/../../third_party/cpython
tests=false
if [[ ${2-} == --test-modules ]]; then
  tests=true
  out=$work/test-modules
  mkdir -p "$out"
fi
source=$work/cpython-$PYTHON
sdk=$work/wasi-sdk
build=$work/interpreter
compiled=$work/interpreter-compiled

fetch() { # <folder> <address>
  if [ ! -e "$1" ]; then
    mkdir -p "$1"
    curl -fsSL "$2" | tar xz --strip-components=1 -C "$1"
  fi
}
fetch "$source" "https://codeload.github.com/python/cpython/tar.gz/refs/tags/v$PYTHON"
platform=linux
in_place=(-i)
if [[ $(uname -s) == Darwin ]]; then
  platform=macos
  in_place+=("")
fi
arch=$(uname -m)
if [[ $arch == aarch64 ]]; then arch=arm64; fi
fetch "$sdk" "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$SDK/wasi-sdk-$SDK.0-$arch-$platform.tar.gz"
fetch "$work/zlib" "https://codeload.github.com/madler/zlib/tar.gz/refs/tags/v$ZLIB"
fetch "$work/bzip2" "https://gitlab.com/bzip2/bzip2/-/archive/bzip2-$BZIP2/bzip2-bzip2-$BZIP2.tar.gz"
fetch "$work/libffi" "https://codeload.github.com/libffi/libffi/tar.gz/refs/tags/v$LIBFFI"

# Enable CPython's argument-count checks (calls.s) without invalidating the cached objects on every rebuild.
for header in "$source"/Include/internal/pycore_{emscripten_trampoline,object}.h; do
  if grep -Fq 'defined(__EMSCRIPTEN__) && defined(PY_CALL_TRAMPOLINE)' "$header"; then
    sed "${in_place[@]}" 's/defined(__EMSCRIPTEN__) && defined(PY_CALL_TRAMPOLINE)/defined(PY_CALL_TRAMPOLINE)/' "$header"
  fi
done

mkdir -p "$build" "$compiled"
clang="$sdk/bin/clang --target=wasm32-wasip1"
if [ ! -e "$build/Makefile" ]; then
  # Without the libraries of this computer, which the configuration would find.
  (cd "$build" && PKG_CONFIG_LIBDIR=/nonexistent CONFIG_SITE=$source/Tools/wasm/wasi/config.site-wasm32-wasi CC=$clang \
    CPP="$sdk/bin/clang-cpp --target=wasm32-wasip1" AR=$sdk/bin/llvm-ar RANLIB=$sdk/bin/ranlib "$source/configure" \
    --host=wasm32-wasip1 --build="$(uname -m)-linux-gnu" --with-build-python="$(command -v python3.14)" \
    --without-doc-strings --without-mimalloc --with-ensurepip=no --disable-test-modules >configure.log 2>&1)
  # In files.c.
  printf '#define HAVE_DUP 1\n#define HAVE_DUP3 1\n#define dup3(from, to, flags) dup2(from, to)\n%s\n' \
    'int dup(int); int dup2(int, int);' >>"$build/pyconfig.h"
fi
# CPython otherwise treats chmod as a successful no-op on WASI, even for read-only databases.
if ! grep -q '^#define HAVE_UMASK 1$' "$build/pyconfig.h"; then
  printf '#define HAVE_CHMOD 1\n#define HAVE_FCHMOD 1\n#define HAVE_FCHMODAT 1\n#define HAVE_UMASK 1\n' >>"$build/pyconfig.h"
  printf 'unsigned umask(unsigned);\n' >>"$build/pyconfig.h"
fi
jobs=$(nproc 2>/dev/null || sysctl -n hw.ncpu)
make -C "$build" -j "$jobs" OPT="-Oz -DNDEBUG -DPY_CALL_TRAMPOLINE" libpython3.14.a Modules/expat/libexpat.a \
  Modules/_decimal/libmpdec/libmpdec.a Modules/_hacl/libHacl_{HMAC,Hash_{BLAKE2,MD5,SHA1,SHA2,SHA3}}.a >"$build/make.log" 2>&1

compile() { # <source files> -- <options>
  local files=()
  while [ "$1" != -- ]; do files+=("$1"); shift; done
  shift
  for file in "${files[@]}"; do $clang -Oz -DNDEBUG "$@" -c "$file" -o "$compiled/$(basename "$file" .c).o"; done
}
python=(-I"$source/Include" -I"$source/Include/internal" -I"$build" -DPy_BUILD_CORE_BUILTIN)
compile "$work"/zlib/{adler32,compress,crc32,deflate,inffast,inflate,inftrees,trees,uncompr,zutil}.c --
compile "$work"/bzip2/{blocksort,huffman,crctable,randtable,compress,decompress,bzlib}.c -- -DBZ_NO_STDIO
compile "$source"/Modules/{zlibmodule,_bz2module}.c -- "${python[@]}" -I"$work/zlib" -I"$work/bzip2" -DHAVE_ZLIB_COPY

# SQLite 3.55.0. Check the upstream SHA3-256 even on a cached archive.
sqlite="$work/sqlite-autoconf-3550000"
if [ ! -f "$sqlite.tar.gz" ]; then
  curl -fsSL "https://www.sqlite.org/2026/sqlite-autoconf-3550000.tar.gz" -o "$sqlite.tar.gz.part"
  mv "$sqlite.tar.gz.part" "$sqlite.tar.gz"
fi
python3.14 - "$sqlite.tar.gz" <<'PY'
import hashlib, pathlib, sys, tarfile
archive = pathlib.Path(sys.argv[1])
with archive.open("rb") as source:
    if hashlib.file_digest(source, "sha3_256").hexdigest() != "21ba795069fe2197759d1622c281c299e1953c6640c327bc5604e2b0a8367a27":
        raise SystemExit(f"SQLite checksum mismatch: {archive}")
    source.seek(0)
    with tarfile.open(fileobj=source) as tar:
        tar.extractall(archive.parent, ["sqlite-autoconf-3550000/sqlite3." + ext for ext in ("c", "h")], filter="data")
PY
compile "$here/sqlite.c" -- -I"$sqlite" -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_GETPID
# Several extensions have a module.c, so give each SQLite object a distinct name.
for file in "$source"/Modules/_sqlite/*.c; do
  $clang -Oz -DNDEBUG "${python[@]}" -I"$sqlite" -DPY_SQLITE_HAVE_SERIALIZE=1 \
    -c "$file" -o "$compiled/sqlite-$(basename "$file" .c).o"
done

# Only libffi's types: foreign-calls.c says why.
types=$work/interpreter-libffi
mkdir -p "$types"
sed 's/@TARGET@/WASM32/; s/@HAVE_LONG_DOUBLE@/1/; s/@FFI_EXEC_TRAMPOLINE_TABLE@/0/; s/@[A-Z_]*@/0/' \
  "$work/libffi/include/ffi.h.in" >"$types/ffi.h"
cp "$work/libffi/src/wasm/ffitarget.h" "$types"
printf '#define HAVE_LONG_DOUBLE 1\n#define FFI_HIDDEN\n' >"$types/fficonfig.h"
ffi=(-I"$types" -I"$work/libffi/include" -DHAVE_FFI_PREP_CIF_VAR=0 -DHAVE_FFI_PREP_CLOSURE_LOC=1)
compile "$work/libffi/src/types.c" "$source"/Modules/_ctypes/{_ctypes,callbacks,callproc,cfield,stgdict}.c \
  "$here/foreign-calls.c" -- "${python[@]}" "${ffi[@]}"
compile "$here"/{files,modes,paths,program,rust-calls,storage,system,tree}.c -- "${python[@]}" -Wall
$clang -mreference-types -c "$here/calls.s" -o "$compiled/calls.o"

# What a C part of a package can call: Python's API and the C library.
nm() { "$sdk/bin/llvm-nm" --extern-only "$@" 2>/dev/null; }
libraries=$sdk/share/wasi-sysroot/lib/wasm32-wasip1
c=("$libraries"/{libc,libm,libwasi-emulated-process-clocks}.a)
{
  nm --defined-only "$build/libpython3.14.a" | awk '$2 ~ /[TDBRS]/ && $3 ~ /^_?Py/ {print $3}'
  nm --defined-only "${c[@]}" | awk '$2 ~ /[TWDBR]/ && ($3 !~ /^_/ || $3 ~ /^(_CLOCK|__wasilibc)_/) {print $3}'
  nm --defined-only "$compiled"/{files,rust-calls,system}.o | awk '$3 ~ /^wasi_snapshot/ {print $3}'
  # Names with an underscore are the C library's own, but its headers bring some into the library of C++.
  comm -12 <(nm --defined-only "${c[@]}" | awk '$2 ~ /[TW]/ && $3 ~ /^_/ {print $3}' | sort -u) \
    <(nm --undefined-only "$libraries/libc++.a" "$libraries/libc++abi.a" | awk '{print $2}' | sort -u)
  if $tests; then printf '%s\n' __assert_fail raise; fi
} | sort -u | sed 's/^/--export=/' >"$work/interpreter-exports.txt"

# The first definition of a function counts, so files.c and system.c take the place of wasi-libc's calls to a host.
$clang -mexec-model=reactor "$compiled"/*.o "$build/libpython3.14.a" "$build"/Modules/_decimal/libmpdec/libmpdec.a \
  "$build"/Modules/_hacl/*.a "$build/Modules/expat/libexpat.a" \
  -lc-printscan-long-double -lwasi-emulated-signal -lwasi-emulated-getpid -lwasi-emulated-process-clocks \
  -Wl,--wrap=__wasilibc_nocwd_fstatat,--wrap=fstat \
  -Wl,--gc-sections,--allow-multiple-definition,--stack-first,-z,stack-size=16777216,--strip-all \
  "-Wl,--growable-table,--export-table,--export=__stack_pointer,@$work/interpreter-exports.txt" \
  -o "$out/interpreter.wasm"

# Use CPython's release-specific lists. Several modules have translation units with the same basename.
test_module() {
  local name=$1 file files=()
  while read -r file; do files+=("$source/Modules/$file"); done < <(
    awk -v name="$name" '$1 ~ ("@" name "$") { for (i=2; i<=NF; i++) if ($i ~ /\.c$/) print $i }' "$source/Modules/Setup.stdlib.in"
  )
  if [[ ${#files[@]} == 0 ]]; then echo "Missing CPython sources for $name" >&2; exit 1; fi
  bash "$here/compiler.sh" "$work" clang -I"$source/Include" -I"$source/Include/internal" -I"$build" \
    -I"$source/Modules" -shared "${files[@]}" -o "$out/$name.so"
}

if $tests; then
  while read -r module; do test_module "$module"; done < "$here/test-modules.txt"
else
  node "$here/library.mjs" "$source/Lib" "$out/interpreter-library.json.br"
fi
ls -l "$out"/interpreter*
