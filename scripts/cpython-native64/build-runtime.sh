#!/usr/bin/env bash
# Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
# Build an out-of-tree native CPython runtime for build.mjs. Never install on the host.
set -euo pipefail

fail() { echo "build-runtime: $*" >&2; exit 1; }
absolute() { (cd "$1" && pwd -P); }

darwin_deps() {
  [[ $# == 3 || $# == 4 ]] || fail "expected OPENSSL_PREFIX GDBM_PREFIX TCLTK_PREFIX [NCURSESW_PREFIX]"
  local openssl gdbm tcltk curses name
  openssl=$(absolute "$1")
  gdbm=$(absolute "$2")
  tcltk=$(absolute "$3")
  [[ -f $openssl/include/openssl/ssl.h && -f $gdbm/include/gdbm.h ]] || fail "missing OpenSSL or GNU dbm headers"
  for name in tcl tk; do
    [[ -f $tcltk/include/$name.h && -f $tcltk/lib/lib${name}8.6.dylib ]] || fail "expected Tcl/Tk 8.6 under $tcltk"
  done

  # Without pkg-config, CPython can link macOS curses but omit its wide APIs.
  if [[ $# == 4 ]]; then
    curses=$(absolute "$4")
    for name in ncursesw panelw; do
      [[ -f $curses/lib/lib$name.dylib ]] || fail "missing lib$name.dylib under $curses/lib"
    done
    export CURSES_CFLAGS="-I$curses/include" CURSES_LIBS="-L$curses/lib -lncursesw"
    export PANEL_CFLAGS="$CURSES_CFLAGS" PANEL_LIBS="-L$curses/lib -lpanelw"
  fi

  export GDBM_CFLAGS="-I$gdbm/include" GDBM_LIBS="-L$gdbm/lib -lgdbm"
  export TCLTK_CFLAGS="-I$tcltk/include" TCLTK_LIBS="-L$tcltk/lib -ltk8.6 -ltcl8.6"
  configure+=(--with-openssl="$openssl" --with-openssl-rpath=auto)
}

[[ $# -ge 2 ]] || fail "usage: build-runtime.sh SOURCE BUILD [macOS library prefixes]"
source_dir=$(absolute "$1")
grep -Eq '^#define PY_VERSION[[:space:]]+"3\.14\.6"$' "$source_dir/Include/patchlevel.h" || fail "expected CPython 3.14.6"
configure=(--without-ensurepip)
platform=$(uname -s)
case $platform in
  Darwin) darwin_deps "${@:3}" ;;
  Linux) [[ $# == 2 ]] || fail "Linux uses system libraries and pkg-config" ;;
  *) fail "expected macOS or Linux" ;;
esac

export CFLAGS="-O3 -DNDEBUG"
# CPython 3.14 builds its machine-code templates with LLVM 19. Keep the
# normal compiler for CPython itself and for the subsequent js2 link.
case ${CPYTHON_VARIANT:-standard} in
  standard) mode=--enable-experimental-jit=no ;;
  debug)
    mode=--with-pydebug
    export CFLAGS="-O0 -g"
    # Keep CPython's symbols in the runtime even when the ELF launcher is stripped.
    if [[ $platform == Linux ]]; then configure+=(--enable-shared --without-static-libpython); fi
    ;;
  free-threaded) mode=--disable-gil ;;
  jit)
    mode=--enable-experimental-jit=yes
    llvm=$(absolute "${JIT_LLVM_PREFIX:?set JIT_LLVM_PREFIX to an LLVM 19 installation}")
    for tool in clang llvm-readobj; do
      version=$("$llvm/bin/$tool" --version)
      [[ $version != *"Apple clang"* && $version =~ (clang|LLVM)" version 19." ]] ||
        fail "expected LLVM 19 $tool under $llvm"
    done
    ;;
  *) fail "expected CPYTHON_VARIANT=standard, debug, jit or free-threaded" ;;
esac

mkdir -p "$2"
build=$(absolute "$2")
[[ $build != "$source_dir" && ! -e $build/Makefile ]] || fail "use a fresh out-of-tree build directory"
cd "$build"
export CC=${CC:-/usr/bin/clang}
"$source_dir/configure" --prefix="$build/local" "${configure[@]}" "$mode"
if [[ $mode == --enable-experimental-jit=yes ]]; then
  if [[ $platform == Darwin ]]; then export SDKROOT=${SDKROOT:-$(/usr/bin/xcrun --show-sdk-path)}; fi
  export PATH="$llvm/bin:$PATH"
fi
# CPython normally warns but succeeds when an extension fails to import.
PYTHONSTRICTEXTENSIONBUILD=1 make -j"${JOBS:-3}" OPT="$CFLAGS"
