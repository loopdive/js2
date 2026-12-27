#!/usr/bin/env bash
# clang as the build of a package calls it, for libraries that the interpreter loads.
# Usage: compiler.sh <work folder> <clang or clang++> <arguments>
set -euo pipefail
work=$1
compiler=$2
shift 2
sdk=$work/wasi-sdk
target=--target=wasm32-wasip1
libraries=$sdk/share/wasi-sysroot/lib/wasm32-wasip1
arguments=()
link=false
for argument in "$@"; do
  case $argument in
    # The headers of this computer's Python. At their place in the order: packages have headers with the same names.
    -I*/include/python3.14) arguments+=("-I$work"/{cpython-3.14.6/Include,interpreter}) ;;
    # For the linker of this computer, unknown to wasm-ld.
    -Wl,--start-group | -Wl,--end-group | -Wl,--as-needed | -Wl,--allow-shlib-undefined | -Wl,-O1 | -Wl,-soname* | -Wl,-rpath*) ;;
    # In the interpreter, or added below.
    -lc | -lm | -ldl | -lpthread | -lstdc++) ;;
    -shared) link=true ;;
    *) arguments+=("$argument") ;;
  esac
done
for argument in "${arguments[@]}"; do if [ "$argument" = -c ]; then link=false; fi; done

if $link; then
  # What is missing comes from the interpreter, the C library too. A library in C++ brings that of C++ along.
  arguments+=(-shared -nostdlib -Wl,--no-entry,--experimental-pic,--unresolved-symbols=import-dynamic,--strip-all)
  if [ "$compiler" = clang++ ]; then
    arguments+=("$work/extensions/exceptions.o" "$libraries"/{libc++,libc++abi}.a)
  fi
  arguments+=("$("$sdk/bin/clang" $target -print-libgcc-file-name)")
fi
options=(-fPIC -O2 -DNDEBUG -D_WASI_EMULATED_{PROCESS_CLOCKS,SIGNAL,GETPID})
if [ "$compiler" = clang++ ]; then options+=(-fignore-exceptions); fi
exec "$sdk/bin/$compiler" $target "${options[@]}" "${arguments[@]}"
