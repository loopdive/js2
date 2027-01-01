#!/usr/bin/env bash
# The two test builds leave the interpreter bundled with the compiler untouched.
set -euo pipefail
mode=${2-}
if [[ $# != 1 && ( $# != 2 || ( $mode != --test-modules && $mode != --threads ) ) ]]; then
  echo "Usage: build.sh <work folder> [--test-modules | --threads]" >&2
  exit 2
fi
write_bytecode=${JS2_PYTHON_WRITE_BYTECODE-0}
if [[ $write_bytecode != 0 && $write_bytecode != 1 ]]; then
  echo "JS2_PYTHON_WRITE_BYTECODE must be 0 or 1" >&2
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
source=$work/cpython-$PYTHON
sdk=$work/wasi-sdk
build=$work/interpreter
target=wasm32-wasip1
threads=false
case $mode in
  --test-modules) out=$work/test-modules ;;
  --threads)
    # CPython embeds __DATE__ and __TIME__ when compiling getbuildinfo.c.
    export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-0}
    threads=true
    target=wasm32-wasip1-threads
    build=$work/interpreter-threads
    out=$work/threaded
    ;;
esac
options="--target=$target"
if $threads; then options+=" -pthread"; fi
clang="$sdk/bin/clang $options"
# Cached objects can retain absolute paths or omit the Argument Clinic signatures.
if [[ -f "$build/Makefile" ]] && {
  grep -Eq '^srcdir[[:space:]]*=[[:space:]]*/' "$build/Makefile" ||
    ! grep -qx '#define WITH_DOC_STRINGS 1' "$build/pyconfig.h"
}; then
  echo "Cached CPython build has an absolute source path or lacks docstrings. Use a fresh work folder." >&2
  exit 1
fi
# A previous build may have left extra sources or objects matching the globs below.
stage=$(mktemp -d "$work/interpreter-build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
compiled=$stage/objects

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

# Check even cached downloads before unpacking sources or running configure.
verified_source() { # <directory> <address> <algorithm> <digest> [<archive members>...]
  local archive="$work/${1##*/}.tar.gz"
  if [ ! -f "$archive" ]; then
    curl -fsSL "$2" -o "$archive.part"
    mv "$archive.part" "$archive"
  fi
  shift 2
  python3.14 - "$archive" "$stage" "$@" <<'PY'
import hashlib, pathlib, sys, tarfile
archive, destination, algorithm, digest, *members = sys.argv[1:]
with pathlib.Path(archive).open("rb") as source:
    if hashlib.file_digest(source, algorithm).hexdigest() != digest:
        raise SystemExit(f"Checksum mismatch: {archive}")
    source.seek(0)
    with tarfile.open(fileobj=source) as tar:
        tar.extractall(destination, members or None, filter="data")
PY
}

# Enable CPython's argument-count checks (calls.s) without invalidating the cached objects on every rebuild.
for header in "$source"/Include/internal/pycore_{emscripten_trampoline,object}.h; do
  if grep -Fq 'defined(__EMSCRIPTEN__) && defined(PY_CALL_TRAMPOLINE)' "$header"; then
    sed "${in_place[@]}" 's/defined(__EMSCRIPTEN__) && defined(PY_CALL_TRAMPOLINE)/defined(PY_CALL_TRAMPOLINE)/' "$header"
  fi
done

# Both builds use the SDK's thread-local storage. Only the single-threaded build
# suppresses thread creation, without including CPython's own pthread_stubs.h.
python3.14 - "$source" <<'PY'
from pathlib import Path
import sys

def adapt(path, original, replacement):
    file = Path(sys.argv[1]) / path
    text = file.read_text()
    if text.count(replacement) == 1:
        return
    if text.count(original) != 1:
        raise SystemExit(f"Unexpected CPython thread configuration in {path}")
    file.write_text(text.replace(original, replacement))

adapt("Include/pyport.h", "#if (!defined(HAVE_PTHREAD_STUBS) &&",
      "#if (!defined(HAVE_PTHREAD_STUBS) && !defined(JS2_WASI_PTHREAD_STUBS) &&")
adapt("Python/thread.c", "#   if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)",
      "#   if !defined(Py_CAN_START_THREADS)")
PY

mkdir -p "$build" "$compiled" "$out"
if [ ! -e "$build/Makefile" ]; then
  # Keep the host's libraries out of configure and absolute build paths out of __FILE__.
  (cd "$build" && PKG_CONFIG_LIBDIR=/nonexistent CONFIG_SITE=$source/Tools/wasm/wasi/config.site-wasm32-wasi CC=$clang \
    CPP="$sdk/bin/clang-cpp $options" AR=$sdk/bin/llvm-ar RANLIB=$sdk/bin/ranlib "../cpython-$PYTHON/configure" \
    --host=wasm32-wasip1 --build="$(uname -m)-linux-gnu" --with-build-python="$(command -v python3.14)" \
    --without-mimalloc --with-ensurepip=no --disable-test-modules >configure.log 2>&1)
  # In files.c.
  printf '#define HAVE_DUP 1\n#define HAVE_DUP3 1\n#define dup3(from, to, flags) dup2(from, to)\n%s\n' \
    'int dup(int); int dup2(int, int);' >>"$build/pyconfig.h"
fi
# CPython otherwise treats chmod as a successful no-op on WASI, even for read-only databases.
if ! grep -q '^#define HAVE_UMASK 1$' "$build/pyconfig.h"; then
  printf '#define HAVE_CHMOD 1\n#define HAVE_FCHMOD 1\n#define HAVE_FCHMODAT 1\n#define HAVE_UMASK 1\n' >>"$build/pyconfig.h"
  printf 'unsigned umask(unsigned);\n' >>"$build/pyconfig.h"
fi
# Keep the capability in the interpreter's configuration, including when rebuilding a cached SDK.
if ! $threads && ! grep -q '^#define JS2_WASI_PTHREAD_STUBS 1$' "$build/pyconfig.h"; then
  printf '#define JS2_WASI_PTHREAD_STUBS 1\n' >>"$build/pyconfig.h"
fi
# Add the declarations missing from wasi-libc in fresh and cached builds.
guest_function() {
  if ! grep -Fqx "#define HAVE_$1 1" "$build/pyconfig.h"; then
    printf '#define HAVE_%s 1\n#ifdef __cplusplus\nextern "C"\n#endif\n%s\n' "$1" "$2" >>"$build/pyconfig.h"
  fi
}
guest_function PIPE 'int pipe(int [2]);'
guest_function WORKING_TZSET 'void tzset(void);'
guest_function PIPE2 'int pipe2(int [2], int);'
guest_function MKFIFO 'int mkfifo(const char *, unsigned);'
guest_function MKFIFOAT 'int mkfifoat(int, const char *, unsigned);'
# Preview 1 has socket types but no resolver header. Use the same SDK's
# declarations with the conventional h_errno accessor for guest extensions.
install_header() {
  if ! cmp -s "$1" "$2"; then
    cp "$1" "$2"
    touch "$build/pyconfig.h"
  fi
}
mkdir -p "$build/sys"
sed 's/^#ifdef __wasilibc_unmodified_upstream$/#ifdef __wasi__/' \
  "$sdk/share/wasi-sysroot/include/wasm32-wasip2/netdb.h" >"$stage/netdb.h"
install_header "$stage/netdb.h" "$build/netdb.h"
install_header "$here/loopback.h" "$build/sys/socket.h"
install_header "$here/copy-range.h" "$build/copy-range.h"
pyconfig_line() {
  grep -Fqx "$1" "$build/pyconfig.h" || printf '%s\n' "$1" >>"$build/pyconfig.h"
}
pyconfig_line '#include "copy-range.h"'
install_header "$here/grp.h" "$build/grp.h"
install_header "$here/xattr.h" "$build/sys/xattr.h"
pyconfig_line '#define USE_XATTRS 1'
pyconfig_line '#include "sys/xattr.h"'
# CPython disables vector I/O and fdopendir for older WASI hosts. Our guest
# handles every iovec, and SDK 29 uses our fd_readdir for directory handles.
for feature in READV WRITEV PREADV PWRITEV FDOPENDIR COPY_FILE_RANGE \
               SOCKET BIND LISTEN CONNECT GETSOCKNAME GETPEERNAME SETSOCKOPT SENDTO RECVFROM \
               SYS_XATTR_H GRP_H GETGRENT GETGRGID GETGID GETEGID \
               NETDB_H ADDRINFO GETADDRINFO GETNAMEINFO GAI_STRERROR GETHOSTBYNAME GETHOSTBYADDR; do
  pyconfig_line "#define HAVE_${feature} 1"
done
jobs=$(nproc 2>/dev/null || sysctl -n hw.ncpu)
make -C "$build" -j "$jobs" \
  OPT="-Oz -DNDEBUG -DPY_CALL_TRAMPOLINE" libpython3.14.a Modules/expat/libexpat.a \
  Modules/_decimal/libmpdec/libmpdec.a Modules/_hacl/libHacl_{HMAC,Hash_{BLAKE2,MD5,SHA1,SHA2,SHA3}}.a >"$build/make.log" 2>&1

compile_as() { # <object name prefix> <source files> -- <options>
  local prefix=$1 files=()
  shift
  while [ "$1" != -- ]; do files+=("$1"); shift; done
  shift
  for file in "${files[@]}"; do $clang -Oz -DNDEBUG "$@" -c "$file" -o "$compiled/$prefix$(basename "$file" .c).o"; done
}
compile() { compile_as "" "$@"; }
source "$here/tzcode.sh"
python=(-I"$source/Include" -I"$source/Include/internal" -I"$build" -DPy_BUILD_CORE_BUILTIN
        "-DJS2_WRITE_BYTECODE=$write_bytecode")
# The upstream WASI configuration omits the standard subinterpreter modules.
compile "$source"/Modules/{_interpreters,_interpqueues,_interpchannels}module.c -- "${python[@]}"
# CPython's original UUID binding with the WASI clock and entropy adapter.
compile "$source/Modules/_uuidmodule.c" "$here/uuid-time.c" -- "${python[@]}" -I"$here" -DHAVE_UUID_H=1
# Both zlib and bzip2 have a compress.c.
compile_as zlib- "$work/zlib/compress.c" --
compile "$work"/zlib/{adler32,crc32,deflate,inffast,inflate,inftrees,trees,uncompr,zutil}.c --
compile "$work"/bzip2/{blocksort,huffman,crctable,randtable,compress,decompress,bzlib}.c -- -DBZ_NO_STDIO
compile "$source"/Modules/{zlibmodule,_bz2module}.c -- "${python[@]}" -I"$work/zlib" -I"$work/bzip2" -DHAVE_ZLIB_COPY

# Only liblzma. No host tools or threads are needed in the guest.
xz="$stage/xz-5.8.4"
verified_source "$xz" "https://github.com/tukaani-project/xz/releases/download/v5.8.4/xz-5.8.4.tar.gz" \
  sha256 0014c7886930454fe8bd4228665b51af55eeae560ea135c9c4cd33f55b2591d9
(cd "$xz" && CC="$clang" CFLAGS="-Oz -DNDEBUG" AR="$sdk/bin/llvm-ar" NM="$sdk/bin/llvm-nm" RANLIB="$sdk/bin/llvm-ranlib" \
  ./configure --host=wasm32-wasi --disable-shared --disable-threads --disable-assembler --disable-nls \
    --disable-xz --disable-xzdec --disable-lzmadec --disable-lzmainfo --disable-scripts --disable-doc \
    >"$work/liblzma-configure.log" 2>&1)
make -C "$xz/src/liblzma" -j "$jobs" liblzma.la >"$work/liblzma-make.log" 2>&1

# Zstandard's single-threaded library, including the dictionary builder.
zstd="$stage/zstd-1.5.7"
verified_source "$zstd" "https://github.com/facebook/zstd/archive/refs/tags/v1.5.7.tar.gz" \
  sha256 37d7284556b20954e56e1ca85b80226768902e2edabd3b649e9e72c0c9012ee3
compile_as zstd- "$zstd"/lib/{common,compress,decompress,dictBuilder}/*.c -- \
  -DZSTD_DISABLE_ASM -DZSTD_LEGACY_SUPPORT=0 -D_WASI_EMULATED_PROCESS_CLOCKS
compile_as cpython- "$source"/Modules/{_lzmamodule.c,_zstd/*.c} -- "${python[@]}" \
  -I"$xz/src/liblzma/api" -I"$zstd/lib"

# CPython 3.14.6 pins this archive in Mac/BuildScript/build-installer.py.
# The generic 32-bit target uses WASI's locks and thread-local storage. The
# guest cannot spawn a thread pool, lock pages or load providers from disk.
openssl="$stage/openssl-3.5.7"
verified_source "$openssl" "https://github.com/openssl/openssl/releases/download/openssl-3.5.7/openssl-3.5.7.tar.gz" \
  sha256 a8c0d28a529ca480f9f36cf5792e2cd21984552a3c8e4aa11a24aa31aeac98e8
(
  cd "$openssl"
  export PATH="$sdk/bin:$PATH" SOURCE_DATE_EPOCH=0
  CC="clang $options" AR=llvm-ar RANLIB=llvm-ranlib \
    CFLAGS="-Oz -D_WASI_EMULATED_GETPID -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS" \
    perl Configure gcc threads --with-rand-seed=getrandom --prefix=/python \
      no-asm no-shared no-dso no-module no-engine no-autoload-config no-async no-sock \
      no-ui-console no-thread-pool no-secure-memory no-filenames no-tests
  make -j "$jobs" build_generated
  make -j "$jobs" libcrypto.a libssl.a
) >"$work/libcrypto-build.log" 2>&1
compile "$source/Modules/_hashopenssl.c" -- "${python[@]}" -I"$openssl/include"
# OpenSSL no-sock has no SSL_set_fd. Supply the guest descriptor adapter at
# that one call site, leaving CPython's memory BIO and certificate checks intact.
awk '
  $0 == "#include \"openssl/ssl.h\"" {
    print
    print "#include \"ssl-fd.h\""
    headers++
    next
  }
  $0 == "        SSL_set_fd(self->ssl, Py_SAFE_DOWNCAST(sock->sock_fd, SOCKET_T, int));" {
    print "        if (js2_ssl_set_fd(self->ssl, sock->sock_fd) < 0) {"
    print "            Py_DECREF(self);"
    print "            return NULL;"
    print "        }"
    calls++
    next
  }
  # A duplicate descriptor can change O_NONBLOCK without changing the
  # Python socket timeout. Re-check the shared flag before a blocking retry.
  $0 == "            return SOCKET_IS_BLOCKING;" {
    print "        {"
    print "            int flags = fcntl(s->sock_fd, F_GETFL);"
    print "            if (flags < 0) return SOCKET_HAS_BEEN_CLOSED;"
    print "            return (flags & O_NONBLOCK) ? SOCKET_IS_NONBLOCKING : SOCKET_IS_BLOCKING;"
    print "        }"
    modes++
    next
  }
  {print}
  END {exit headers != 1 || calls != 1 || modes != 1}
' "$source/Modules/_ssl.c" >"$stage/_ssl.c"
(cd "$stage" && compile _ssl.c -- "${python[@]}" -I"$source/Modules" -I"$openssl/include" -I"$here")

# SQLite 3.55.0.
sqlite="$stage/sqlite-autoconf-3550000"
verified_source "$sqlite" "https://www.sqlite.org/2026/sqlite-autoconf-3550000.tar.gz" \
  sha3_256 21ba795069fe2197759d1622c281c299e1953c6640c327bc5604e2b0a8367a27 sqlite-autoconf-3550000/sqlite3.{c,h}
compile "$here/sqlite.c" -- -I"$sqlite" -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_GETPID
compile_as sqlite- "$source"/Modules/_sqlite/*.c -- "${python[@]}" -I"$sqlite" -DPY_SQLITE_HAVE_SERIALIZE=1

# The libffi Wasm backend needs Emscripten. Use its types with the guest's own call bridge.
types=$work/interpreter-libffi
mkdir -p "$types"
sed 's/@TARGET@/WASM32/; s/@HAVE_LONG_DOUBLE@/1/; s/@FFI_EXEC_TRAMPOLINE_TABLE@/0/; s/@[A-Z_]*@/0/' \
  "$work/libffi/include/ffi.h.in" >"$types/ffi.h"
cp "$work/libffi/src/wasm/ffitarget.h" "$types"
printf '#define HAVE_LONG_DOUBLE 1\n#define FFI_HIDDEN\n' >"$types/fficonfig.h"
ctypes="$source/Modules/_ctypes"
# Only Python and its helpers are callable. Keep the GIL and check guest errors even for CDLL(None).
awk '/^    cc = FFI_DEFAULT_ABI;/ {print "    flags |= FUNCFLAG_PYTHONAPI;"; n++} {print} END {exit n != 1}' \
  "$ctypes/callproc.c" >"$stage/callproc.c"
ffi=(-I"$types" -I"$work/libffi/include" -I"$ctypes" -DHAVE_FFI_PREP_CIF_VAR=0 -DHAVE_FFI_PREP_CLOSURE_LOC=1)
compile "$work/libffi/src/types.c" "$here/ctypes-conversions.c" "$ctypes"/{callbacks,cfield,stgdict}.c "$stage/callproc.c" \
  "$here"/{ffi-closures,foreign-calls}.c -- "${python[@]}" "${ffi[@]}"
# Use the SDK's declarations. mappings.c supplies the operations on guest files.
# Defer truncation until the guest has reserved the resized view. Only this module
# performs ftruncate immediately before mremap. All other code uses the ordinary libc call.
compile "$source/Modules/mmapmodule.c" -- "${python[@]}" -D_WASI_EMULATED_MMAN -DHAVE_MREMAP=1 -Dftruncate=js2_check_resize
compile "$here/mappings.c" -- "${python[@]}" -D_WASI_EMULATED_MMAN -Wall
source "$here/file-control.sh"
compile "$source/Modules/grpmodule.c" -- "${python[@]}"
compile "$here"/{blocks,copy-range,datagrams,file-control,files,groups,loopback,modes,paths,pipes,program,resolver,rust-calls,sockets,storage,streams,system,tree,xattr}.c -- "${python[@]}" -Wall
$clang -mreference-types -c "$here/calls.s" -o "$compiled/calls.o"

# What a C part of a package can call: Python's API and the C library.
nm() { "$sdk/bin/llvm-nm" --extern-only "$@" 2>/dev/null; }
# Inspect the archive's signatures without linking the rest of the guest. The final link still resolves all dependencies.
nm --defined-only "$build/libpython3.14.a" | awk '$2 ~ /[TDBRS]/ && $3 ~ /^_?Py/ {print $3}' | sort -u >"$stage/api.txt"
sed 's/^/--export=/' "$stage/api.txt" >"$stage/api-exports.txt"
libraries=$sdk/share/wasi-sysroot/lib/$target
api=(--no-entry --allow-undefined "@$stage/api-exports.txt" "$build/libpython3.14.a")
reactor=(-mexec-model=reactor)
if $threads; then
  # Even this intermediate link needs the thread-local definition of errno.
  api+=(--shared-memory --import-memory --max-memory=4294967296 "$libraries/libc.a")
  reactor+=(-Wl,--shared-memory,--import-memory,--export-memory,--max-memory=4294967296,--export=__tls_base,--export=__errno_location)
fi
"$sdk/bin/wasm-ld" "${api[@]}" -o "$stage/api.wasm"
# Wasm types alone cannot distinguish a variadic argument block from an ordinary pointer.
echo '#include <Python.h>' | $clang "${python[@]}" -fsyntax-only -Xclang -ast-dump=json -x c - >"$stage/api.json"
node --experimental-wasm-type-reflection "$here/api.mjs" "$stage"
$clang -mreference-types -c "$stage/ffi-calls.s" -o "$compiled/ffi-calls.o"
compile "$here/symbols.c" -- -I"$stage" -Wall
c=("$libraries"/{libc,libm,libwasi-emulated-process-clocks}.a)
{
  cat "$stage/api.txt"
  echo tzset
  nm --defined-only "${c[@]}" | awk '$2 ~ /[TWDBR]/ && ($3 !~ /^_/ || $3 ~ /^(_CLOCK|__wasilibc)_/) {print $3}'
  nm --defined-only "$compiled"/{files,rust-calls,sockets,system}.o | awk '$3 ~ /^wasi_snapshot/ {print $3}'
  nm --defined-only "$compiled"/{copy-range,datagrams,loopback,resolver,sockets,xattr}.o |
    awk '$2 == "T" && $3 !~ /^(js2_|__wasi_|wasi_snapshot)/ {print $3}'
  # Names with an underscore are the C library's own, but its headers bring some into the library of C++.
  comm -12 <(nm --defined-only "${c[@]}" | awk '$2 ~ /[TW]/ && $3 ~ /^_/ {print $3}' | sort -u) \
    <(nm --undefined-only "$libraries/libc++.a" "$libraries/libc++abi.a" | awk '{print $2}' | sort -u)
  if [[ -n $mode ]]; then printf '%s\n' __assert_fail raise; fi
} | sort -u | sed 's/^/--export=/' >"$build-exports.txt"

# The first definition of a function counts, so files.c and system.c take the place of wasi-libc's calls to a host.
$clang "${reactor[@]}" "$compiled"/*.o "$xz/src/liblzma/.libs/liblzma.a" "$build/libpython3.14.a" \
  "$build"/Modules/_decimal/libmpdec/libmpdec.a \
  "$openssl/libssl.a" "$openssl/libcrypto.a" "$build"/Modules/_hacl/*.a "$build/Modules/expat/libexpat.a" \
  -lc-printscan-long-double -lwasi-emulated-signal -lwasi-emulated-getpid -lwasi-emulated-process-clocks \
  -Wl,--wrap=__wasilibc_nocwd_fstatat,--wrap=fstat,--wrap=pselect \
  -Wl,--gc-sections,--allow-multiple-definition,--stack-first,-z,stack-size=16777216,--strip-all \
  "-Wl,--growable-table,--export-table,--export=__stack_pointer,@$build-exports.txt" \
  -o "$out/interpreter.wasm"

if [[ -n $mode ]]; then source "$here/test-modules.sh"; fi
if [[ $mode != --test-modules ]]; then
  node "$here/library.mjs" "$source/Lib" "$out/interpreter-library.json.br" "$build" "$stage/zic"
fi
ls -l "$out"/interpreter*
