#!/usr/bin/env bash
# Builds a package with parts in C for the interpreter (README.md), from its source at PyPI, and unpacks it.
# Usage: extension.sh <work folder of build.sh> <package, such as regex==2026.12.28> <folder for packages>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(realpath "$1")
package=$2
packages=$(realpath -m "$3")
sdk=$work/wasi-sdk
settings=$work/extension-settings
wheels=$(mktemp -d)
trap 'rm -rf "$wheels"' EXIT

clang="$sdk/bin/clang --target=wasm32-wasip1"
# A relocatable library whose missing functions come from the interpreter. The C library is there already.
export CC="$clang -fPIC -O2 -DNDEBUG -D_WASI_EMULATED_PROCESS_CLOCKS -I$work/cpython-3.14.6/Include -I$work/interpreter"
export LDSHARED="$clang -shared -nostdlib -Wl,--no-entry,--experimental-pic,--unresolved-symbols=import-dynamic,--strip-all"
export AR=$sdk/bin/llvm-ar CFLAGS="" LDFLAGS=""
# The settings that a build asks Python for, so that it builds for the interpreter and not for this computer.
python3.14 "$here/extension-settings.py" "$work/interpreter" "$settings"
export _PYTHON_SYSCONFIGDATA_PATH=$settings _PYTHON_SYSCONFIGDATA_NAME=_sysconfigdata__wasi_wasm32-wasi _PYTHON_HOST_PLATFORM=wasi-wasm32

python3.14 -m pip wheel --quiet --no-deps --no-cache-dir --no-binary :all: --only-binary setuptools,wheel --wheel-dir "$wheels" "$package"
python3.14 -m zipfile -e "$wheels"/*.whl "$packages"
