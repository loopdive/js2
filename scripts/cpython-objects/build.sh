#!/usr/bin/env bash
# Compiles CPython's objects to third_party/cpython/objects.wasm, and its integers alone to integers.wasm (README.md). Usage: build.sh <work folder>
set -euo pipefail
PYTHON=3.14.6
SDK=29
here=$(cd "$(dirname "$0")" && pwd)
out=$here/../../third_party/cpython
work=$(realpath -m "$1")
source=$work/cpython-$PYTHON
sdk=$work/wasi-sdk
build=$work/build
mkdir -p "$source" "$sdk" "$build" "$work/generated" "$out"

if [ ! -e "$source/configure" ]; then
  curl -fsSL "https://codeload.github.com/python/cpython/tar.gz/refs/tags/v$PYTHON" | tar xz --strip-components=1 -C "$source"
fi
if [ ! -e "$sdk/bin/clang" ]; then
  curl -fsSL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$SDK/wasi-sdk-$SDK.0-$(uname -m)-linux.tar.gz" |
    tar xz --strip-components=1 -C "$sdk"
fi

if [ ! -e "$build/Makefile" ]; then
  (cd "$build" && CONFIG_SITE=$source/Tools/wasm/wasi/config.site-wasm32-wasi CC="$sdk/bin/clang --target=wasm32-wasip1" \
    CPP="$sdk/bin/clang-cpp --target=wasm32-wasip1" AR=$sdk/bin/llvm-ar RANLIB=$sdk/bin/ranlib "$source/configure" \
    --host=wasm32-wasip1 --build="$(uname -m)-linux-gnu" --with-build-python="$(command -v python3.14)" \
    --without-doc-strings --without-mimalloc CFLAGS="-ffunction-sections -fdata-sections" >configure.log 2>&1)
fi
# Of the modules, those that the objects call.
modules=$(echo Modules/{posix,signal,atexit,_datetime,_functools,math,itertools}module.o Modules/faulthandler.o)
make -C "$build" -j "$(nproc)" OPT="-Oz -DNDEBUG" MODOBJS="$modules" libpython3.14.a >"$build/make.log" 2>&1

# The lists that the source has no array of.
generated=$work/generated
{
  echo '#include <Python.h>'
  types=$(sed -n '/^static PyTypeObject\* static_types\[\]/,/^};/p' "$source/Objects/object.c" | sed '/^#ifdef/,/^#endif/d' | grep -o '&_\?Py[A-Za-z_]*' | tr -d '&')
  for type in $types; do echo "extern PyTypeObject $type;"; done
  echo 'PyTypeObject *js2_types[] = {'
  for type in $types; do echo "    &$type,"; done
  echo '};'
  echo 'const int js2_type_count = sizeof(js2_types) / sizeof(*js2_types);'
} >"$generated/types.c"
{
  # They are static in their file.
  echo '#include "Objects/exceptions.c"'
  echo 'PyTypeObject *js2_exceptions[] = {'
  sed -n '/^static struct static_exception static_exceptions\[\]/,/^};/p' "$source/Objects/exceptions.c" |
    sed -n 's/^ *ITEM(\([A-Za-z]*\)).*/    \&_PyExc_\1,/p'
  echo '};'
  echo 'const int js2_exception_count = sizeof(js2_exceptions) / sizeof(*js2_exceptions);'
} >"$generated/exceptions.c"
{
  echo '__attribute__((used)) const char js2_called_names[] ='
  cat "$source"/Objects/*.c "$source/Python/bltinmodule.c" | grep -o '_Py_ID([A-Za-z_]*)' | sort -u | sed 's/_Py_ID(\(.*\))/    "\1 "/'
  echo ';'
  echo '__attribute__((used)) const char js2_absent_names[] ='
  sed 's/.*/    "& "/' "$here/absent.txt"
  echo ';'
} >"$generated/names.c"

compiled=$work/compiled
rm -rf "$compiled"
mkdir -p "$compiled"
for file in "$here"/{objects,integers,functions,replacements,alone}.c "$generated"/{types,exceptions,names}.c; do
  "$sdk/bin/clang" --target=wasm32-wasip1 -Oz -ffunction-sections -fdata-sections -DNDEBUG -DPy_BUILD_CORE \
    -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_GETPID -D_WASI_EMULATED_PROCESS_CLOCKS \
    -I"$source/Include" -I"$source/Include/internal" -I"$build" -I"$source" \
    -c "$file" -o "$compiled/$(basename "$file" .c).o"
done

# The first definition of a function counts, so ours take the place of CPython's. The relocations and the symbols stay
# in the file: with them the compiler takes out what a program does not use.
mapfile -t exports < <(sed 's/^/-Wl,--export=/' "$here/exports.txt")
"$sdk/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor \
  "$compiled"/{objects,integers,functions,replacements,types,exceptions,names}.o "$build/libpython3.14.a" \
  -lwasi-emulated-signal -lwasi-emulated-getpid -lwasi-emulated-process-clocks \
  -Wl,--gc-sections,--allow-multiple-definition,--stack-first,-z,stack-size=1048576,--strip-debug,--emit-relocs \
  "${exports[@]}" -o "$out/objects.wasm" 2> >(grep -v "Wno-\|warning: function signature" >&2)
# No integer comes to the functions in the list, which stay undefined: a call of one stops the program.
"$sdk/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor "$compiled"/{integers,alone}.o \
  -Wl,--gc-sections,--allow-undefined-file="$here/undefined.txt",--stack-first,-z,stack-size=65536,--strip-debug,--emit-relocs -o "$out/integers.wasm"
cp "$source/LICENSE" "$out/objects.LICENSE"
ls -l "$out"/*.wasm
