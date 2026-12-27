#!/usr/bin/env bash
# Compiles CPython with its interpreter to third_party/cpython/interpreter.wasm (README.md). Usage: build.sh <work folder>
set -euo pipefail
PYTHON=3.14.6
SDK=29
ZLIB=1.3.1
BZIP2=1.0.8
LIBFFI=3.5.2
here=$(cd "$(dirname "$0")" && pwd)
out=$here/../../third_party/cpython
work=$(realpath -m "$1")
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
fetch "$sdk" "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$SDK/wasi-sdk-$SDK.0-$(uname -m)-linux.tar.gz"
fetch "$work/zlib" "https://codeload.github.com/madler/zlib/tar.gz/refs/tags/v$ZLIB"
fetch "$work/bzip2" "https://gitlab.com/bzip2/bzip2/-/archive/bzip2-$BZIP2/bzip2-bzip2-$BZIP2.tar.gz"
fetch "$work/libffi" "https://codeload.github.com/libffi/libffi/tar.gz/refs/tags/v$LIBFFI"

mkdir -p "$build" "$compiled"
clang="$sdk/bin/clang --target=wasm32-wasip1"
if [ ! -e "$build/Makefile" ]; then
  # Without the libraries of this computer, which the configuration would find.
  (cd "$build" && PKG_CONFIG_LIBDIR=/nonexistent CONFIG_SITE=$source/Tools/wasm/wasi/config.site-wasm32-wasi CC=$clang \
    CPP="$sdk/bin/clang-cpp --target=wasm32-wasip1" AR=$sdk/bin/llvm-ar RANLIB=$sdk/bin/ranlib "$source/configure" \
    --host=wasm32-wasip1 --build="$(uname -m)-linux-gnu" --with-build-python="$(command -v python3.14)" \
    --without-doc-strings --without-mimalloc --with-ensurepip=no --disable-test-modules >configure.log 2>&1)
fi
make -C "$build" -j "$(nproc)" OPT="-Oz -DNDEBUG" python.wasm >"$build/make.log" 2>&1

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
compile "$here"/{files,program}.c -- "${python[@]}" -Wall

# The first definition of a function counts, so files.c takes the place of wasi-libc's calls to a host.
$clang -mexec-model=reactor "$compiled"/*.o "$build/libpython3.14.a" "$build"/Modules/_decimal/libmpdec/libmpdec.a \
  "$build"/Modules/_hacl/*.a "$build/Modules/expat/libexpat.a" \
  -lwasi-emulated-signal -lwasi-emulated-getpid -lwasi-emulated-process-clocks \
  -Wl,--gc-sections,--allow-multiple-definition,--stack-first,-z,stack-size=16777216,--strip-all \
  -o "$out/interpreter.wasm"

node "$here/library.mjs" "$source/Lib" "$out/interpreter-library.json.br"
ls -l "$out"/interpreter*
