# Native CPython on macOS and Linux ARM64

Use this with the native library target from #10574. The runtime links
CPython's original C implementation. The host interpreter executes Python
code and the built-in colorsys module calls the js2 AOT functions. Keep its
results separate from direct AOT coverage and the WASI guest measurements.

The default keeps CPython's original C statistics accelerator. Export
`CPYTHON_STATISTICS=python` before the js2 link or Linux container build
to compile the original Python normal quantile function. Use the same
`--modules test.test_statistics test.test_colorsys test.test_inspect.test_inspect`
selection for both configurations. The `aot` list names the compiled
modules, including `_statistics` when the Python accelerator was selected.
CPython still executes the rest of `statistics.py`.

## Linux with an isolated X display

Run from the checkout with pnpm dependencies installed and a local
Docker daemon capable of running Linux ARM64. Allow three CPUs and
12 GiB of RAM for regular runs. Only the base image and Debian toolchain setup need
network access inside Docker. The script copies a bundled compiler,
test drivers and archives into a temporary build context. It mounts
no host directories. Tests run as an unprivileged user without external
network access. Xvfb provides a private display and clipboard.

Use the CPython archive from the native target README. Debian's Tcl/Tk
8.6 is the default. For Tk 9 and the upstream CPython test inputs, set
the optional variables below. The build verifies all archives by SHA-256
before extraction.

```sh
export TCLTK_DIST="$work"
for pkg in tcl tk; do
  archive="${pkg}9.0.3-src.tar.gz"
  curl -fsSL "https://downloads.sourceforge.net/project/tcl/Tcl/9.0.3/$archive" -o "$work/$archive"
done
export PYTHON_TESTDATA="$work/testdata.tar.gz"
rev=a226968296ab3054903aa4d0b453714310ebf3e7
curl -fsSL "https://codeload.github.com/python/pythontestdotnet/tar.gz/$rev" -o "$PYTHON_TESTDATA"
```

## Offline test data on both targets

The archive supplies eight hashlib vectors, fourteen multibyte codec maps
and two Unicode 16.0.0 files. The loader verifies its SHA-256 before
giving the bytes to tar. It flattens the versioned inputs because
CPython's open_urlresource looks up only the basename in Lib/test/data.
No tests or support modules are patched. An existing file with different
contents stops the install before it writes any files.

The Docker build installs these files when PYTHON_TESTDATA is set. For
a native build outside Docker run the installer in a disposable CPython
source tree. Only test_unicodedata needs CPython's network resource flag
in the selection below. Its normalization case checks this flag before
reading the cache. Keep urlfetch disabled. The Linux container runs with
networking disabled even with the resource flag.

```sh
node scripts/cpython-testdata.mjs "$PYTHON_TESTDATA" "$src/Lib/test/data"
set -- test.test_codecmaps_cn test.test_codecmaps_hk test.test_codecmaps_jp \
  test.test_codecmaps_kr test.test_codecmaps_tw test.test_ucn test.test_unicodedata
"$build/python3.14-js2" -IBS tests/dogfood/cpython/native-suite.py \
  --out "$work/unicode" --jobs 1 --resources cpu,network --modules "$@"
```

For the embedded WASI runtime use a separate pristine Lib tree. The
archive is loaded into the guest snapshot after verifying all 2,411
original library files. Use either --test-data with the complete archive
or --hashlib-data with the extracted legacy directory. The report
records hashlibData and unicodeData for the selected inputs.

```sh
pnpm -s run test:cpython "$lib" --test-data "$PYTHON_TESTDATA" \
  --target wasm --timeout-ms 300000 "$@"
```

Both runners report incomplete results for individual skips. In
particular test_ucn.test_issue16335 requires 64-bit addressing and a
12 GiB test budget. The embedded target also lacks subprocess support.

On Linux ARM64 the following isolated run includes the very large
character name, random bit and random byte tests. Keep the network
resource for the cached normalization data. Docker still blocks
external connections. Use the same seven positional arguments above.

```sh
CPYTHON_CONTAINER_MEMORY=14g CPYTHON_VARIANT=jit CPYTHON_STATISTICS=python \
  bash scripts/cpython-native64/linux.sh "$work/cpython.tgz" "$work/unicode-large" \
    --jobs 1 --timeout 900 --memlimit 13G --resources cpu,network --modules "$@" test.test_random
```

### Memory budgets for the embedded interpreter

The embedded runner also accepts CPython's `--memlimit` setting. It
calls `test.support.set_memlimit` before importing a selected test
module. Each module records the requested setting and the number of
bytes recognized by CPython. The default leaves large tests disabled.

```sh
node --import tsx scripts/check-cpython.mjs "$lib" --target wasm \
  --test-modules "$work/threaded" --memlimit 2G test.test_bytes
```

This setting enables tests. It does not allocate memory or enforce a cap.
Choose it only when the host and guest have enough address space. The
32-bit guest can exercise constructor and replacement overflow cases
that CPython skips on a 64-bit platform. Keep its report separate from
the native free-threaded run with `-bb`. The latter can run the
BytesWarning, subprocess and concurrency cases.

## Cross-version pickle tests

The Linux image includes Debian's Python 3.11. To exercise older and
newer pickle implementations in the same run, supply these original
CPython releases. The optional build verifies all three archives before
extracting them, builds each offline, and checks its version and _pickle
import. Only the versioned peer commands are added to PATH. CPython
3.14.6 runs its own test_xpickle and launches xpickle_worker.py.

```sh
export CPYTHON_XPICKLE_DIST="$work/xpickle"
mkdir -p "$CPYTHON_XPICKLE_DIST"
while read -r _ archive; do
  version=${archive#Python-}
  curl -fsSL "https://www.python.org/ftp/python/${version%.tar.xz}/$archive" \
    -o "$CPYTHON_XPICKLE_DIST/$archive"
done < scripts/cpython-native64/xpickle.sha256
bash scripts/cpython-native64/linux.sh "$work/cpython.tgz" "$work/pickle" \
  --jobs 1 --timeout 900 --resources xpickle,cpu --modules test.test_xpickle
```

Keep the unmodified discovery range. Missing versions generate class
skips, so a successful exchange with four releases still gives a
nonzero exit from the strict runner. Unset CPYTHON_XPICKLE_DIST to
build without the three extra interpreters.

## Linux test packages and execution

For the property and time zone cases, optionally provide a directory
of pure Python wheels. The image installs the verified wheels offline
in its private test prefix. Keep this directory separate from the
packages of any application. The time zone snapshot is historical.

```sh
export CPYTHON_TEST_WHEELS="$work/wheels"
python3 -m pip download --only-binary=:all: --require-hashes -d "$CPYTHON_TEST_WHEELS" \
  -r scripts/cpython-native64/test-requirements.txt
```

Give each invocation a fresh report directory. It contains the image
ID, run log and a results directory. A nonzero exit is expected if any
cases are skipped. The wide run includes a roughly 6 GiB ZIP64 test.
Run large-memory cases separately with one worker.

Set `CPYTHON_TEST_TZ=Europe/Berlin` on the Linux invocation to exercise
non-UTC cases. By default the container keeps its own time zone. The
image exposes the installed EUC-JP, Norwegian and Serbian Latin locales
under their historical names in a private locale directory. The report
records TZ, warning flags, context inheritance and environment isolation.
Expected failures are reported separately and never earn a pass. A
skipped subtest can produce several skip events for one recorded case.

CPython's `--memlimit` determines which cases it selects. It does not
bound peak memory. Even a 17 GiB container killed the HMAC worker when
all three large cases ran in one process. Use the split runner below
with the image ID from the desktop run. The runner requires the same
152 colorsys and HMAC cases and writes a combined JUnit report.

```sh
run=scripts/cpython-native64/linux.sh
bash "$run" "$work/cpython.tgz" "$work/desktop" --jobs 1 --timeout 900 \
  --resources gui,cpu,walltime,subprocess --modules test.test_tkinter test.test_ttk \
  test.test_ttk_textonly test.test_idle test.test_tcl test.test_turtle
bash "$run" "$work/cpython.tgz" "$work/linux" --jobs 2 --timeout 900 --all \
  --resources xpickle,cpu,largefile,extralargefile,curses,decimal,subprocess,walltime,gui
bash "$run" "$work/cpython.tgz" "$work/linux-large" --jobs 1 --timeout 900 \
  --memlimit 9G --resources cpu --modules test.test_hashlib
cid=$(docker create --init --pull=never --platform linux/arm64 --memory=12g --cpus=3 \
  --network=none --cap-drop=ALL --security-opt no-new-privileges \
  --entrypoint build/python3.14-js2 "$(cat "$work/desktop/image-id")" \
  -IBS native64.py --split-bigmem --xml /tmp/results.xml)
docker start -a "$cid"
docker cp "$cid:/tmp/results.xml" "$work/hmac.xml"
docker rm "$cid"
bash "$run" "$work/cpython.tgz" "$work/loopback" --jobs 1 --resources network,subprocess,cpu \
  --modules test.test_socketserver test.test_epoll
```

The loopback example enables CPython's network resource inside Docker's
isolated network namespace. The container still has no external route.
Tk 9.0.3 uses the archive checksums from CPython's Mac installer. The
144 dpi display exercises all 29 cases requiring Tk 8.7 or later. IDLE's
X11 sidebar mouse wheel test still fails with Tk 9, including on the
unmodified upstream interpreter. Leave `TCLTK_DIST` unset for Tk 8.6.

For terminal tests give the container a real TTY and a private home.
Keep environment processing enabled for test_builtin and use verbose
mode for test_math. JUnit capture replaces the streams and causes six
terminal cases to skip. Check the verbose output for 236 passes.

```sh
docker run --rm --platform linux/arm64 --pull=never --init --network=none \
  --cap-drop=ALL --security-opt no-new-privileges --cpus=2 --memory=4g \
  --tty --entrypoint sh "$(cat "$work/desktop/image-id")" -ec '
    HOME=$(mktemp -d)
    export HOME TERM=xterm-256color
    unset PYTHON_HISTORY
    test -t 0 && test -t 1 || exit 3
    exec timeout 500 build/python3.14-js2 -s -B -m test --single-process -v \
      -u cpu,subprocess test_builtin test_math'
```

CPython tests two mutually exclusive builds of the C decimal module.
Use separate output directories and inspect both summaries. The strict
runner exits 1 in each case because the other build has required tests.
With `CPYTHON_DECIMAL=standard` the expected result is 726/732. With
`extra` the build enables EXTRA_FUNCTIONALITY for _decimal only and
729/732 pass. The summary records the runtime capability in `decimalExtra`.

```sh
CPYTHON_VARIANT=jit CPYTHON_STATISTICS=python CPYTHON_DECIMAL=extra \
  bash "$run" "$work/cpython.tgz" "$work/extra" --jobs 1 --timeout 900 \
  --resources decimal,cpu,subprocess --modules test.test_decimal
```

Linux accepts the same `CPYTHON_VARIANT` as macOS. Docker installs GDB
for the debug variant and LLVM 19 for the JIT. CPython's debug build
keeps its symbols in libpython next to the executable. GDB loads
CPython's own python-gdb.py for the renamed executable.

```sh
CPYTHON_VARIANT=debug bash "$run" "$work/cpython.tgz" "$work/debug" --jobs 2 --timeout 540 \
  --resources cpu,subprocess,walltime --modules test.test_gdb.test_backtrace \
  test.test_gdb.test_cfunction test.test_gdb.test_cfunction_full test.test_gdb.test_misc \
  test.test_gdb.test_pretty_print test.test_sys test.test_capi test.test_colorsys
CPYTHON_VARIANT=jit bash "$run" "$work/cpython.tgz" "$work/jit" --jobs 2 --timeout 900 \
  --resources cpu,subprocess,walltime --modules test.test_sys test.test_capi test.test_colorsys
CPYTHON_VARIANT=free-threaded bash "$run" "$work/cpython.tgz" "$work/free" --jobs 1 \
  --resources cpu,subprocess,walltime --memlimit 5G --modules test.test_free_threading \
  test.test_zoneinfo test.test_math_property test.test_binascii test.test_colorsys test.test_sys
```

## macOS prerequisites

Use a fresh out-of-tree CPython 3.14.6 source and build directory, Apple
Clang, OpenSSL 3, GNU dbm, and Tcl/Tk 8.6. CPython's build tools require
paths without whitespace. Supply installed prefixes or prepare local ones
as below. The local build writes to the work directory only. Tcl/Tk is
built with Cocoa support. An optional ncursesw prefix enables wide-character terminal calls.
Running the interpreter needs the libraries at
these prefixes.

```sh
set -eu
work=$(mktemp -d)
deps="$work/deps"
mkdir "$deps"
export CC=/usr/bin/clang
(
  cd "$work"
  curl -fsSL https://ftp.gnu.org/gnu/gdbm/gdbm-1.26.tar.gz -o gdbm.tar.gz
  tclurl=https://downloads.sourceforge.net/project/tcl/Tcl/8.6.18
  curl -fsSL "$tclurl/tcl8.6.18-src.tar.gz" -o tcl.tar.gz
  curl -fsSL "$tclurl/tk8.6.18-src.tar.gz" -o tk.tar.gz
  shasum -a 256 -c - <<'CHECKSUMS'
6a24504a14de4a744103dcb936be976df6fbe88ccff26065e54c1c47946f4a5e  gdbm.tar.gz
14f9af32b1767ff718477a8f974ad03c34341097e6b43f4ce54644ee974e268e  tcl.tar.gz
95cd528a80f5e4bdb557af9b14a7197d6860793a3894e25e7c9fad2ed05d4c3c  tk.tar.gz
CHECKSUMS
  for archive in gdbm tcl tk; do tar -xzf "$archive.tar.gz"; done
  export CFLAGS="-O3 -DNDEBUG"
  (cd gdbm-1.26
   ./configure --prefix="$deps" --disable-dependency-tracking --without-readline --disable-static
   make -j3 -C src && make -C src install)
  (cd tcl8.6.18/unix
   ./configure --prefix="$deps" --enable-threads --enable-64bit
   make -j3 && make install)
  (cd tk8.6.18/unix
   ./configure --prefix="$deps" --enable-aqua=yes --without-x --with-tcl="$deps/lib" --enable-64bit
   make -j3 && make install)
)
```

## Build and verify on macOS

Set `src` to the CPython release tree from the native target README.
Use a fresh build directory. The example uses Homebrew for xz, zstd,
SQLite, OpenSSL and ncurses. Omit the final prefix to use the system curses library.
Set CPPFLAGS and LDFLAGS for your own installation.
The build stops on missing extensions or import failures. Check the
linked interpreter again because dynamically loaded modules resolve
symbols from its executable.

```sh
variant=${CPYTHON_VARIANT:-standard}
build="$work/build-$variant"
export CPPFLAGS="-I$(brew --prefix xz)/include -I$(brew --prefix sqlite)/include -I$(brew --prefix zstd)/include"
export LDFLAGS="-L$(brew --prefix xz)/lib -L$(brew --prefix sqlite)/lib -L$(brew --prefix zstd)/lib"
curses=$(brew --prefix ncurses)
bash scripts/cpython-native64/build-runtime.sh "$src" "$build" "$(brew --prefix openssl@3)" "$deps" "$deps" "$curses"
node --import tsx scripts/cpython-native64/build.mjs "$src" "$build"
python="$build/python3.14-js2"
(cd "$build" && "$python" -IB "$src/Tools/build/check_extension_modules.py" --strict)
"$python" -IB tests/dogfood/cpython/test_native_suite.py
```

## Optional CPython configurations

The default is the standard interpreter. To cover the conditional tests,
repeat the build and verification above in a new directory for each mode.
Choose one before setting `variant` and `build`. Leave the default GIL and
JIT environment settings intact. Check the linked process and its workers.

- Set `export CPYTHON_VARIANT=debug` for CPython's debug ABI. This enables
  `--with-pydebug` and compiles CPython with `-O0 -g`. The js2 AOT
  functions remain optimized. On Linux the debug build keeps symbols
  in shared libpython. The container also sets `LD_LIBRARY_PATH` to
  its build directory so CPython's own `Programs/_testembed` and
  child processes can load that library.
- Set `export CPYTHON_VARIANT=free-threaded` for the t ABI with
  `--disable-gil`. The built-in colorsys module must leave the GIL disabled.
  The native64.py check exercises concurrent tuples, exceptions and reentry.
- For CPython's experimental JIT use the following settings. CPython 3.14
  requires upstream LLVM 19 for its JIT templates, a recent Python for
  regeneration and the macOS SDK. The C runtime and js2 link still use
  Apple Clang. Set the prefix to the directory containing bin/clang and
  bin/llvm-readobj. The tested upstream macOS ARM64 release was 19.1.7.

```sh
export CPYTHON_VARIANT=jit
export JIT_LLVM_PREFIX="$work/llvm-19"
export PYTHON_FOR_REGEN="$work/build-standard/python.exe"
```

These are distinct builds of the upstream interpreter. The same js2 AOT
module is linked in each. Inspect `debug`, `freeThreaded`, `gilEnabled`,
`jitAvailable`, `jitEnabled` and `testPackages` in summary.json.
The official test_sys cases exercise JIT availability, enablement and
execution in child processes. Compare successful case names across
configurations and keep the original reports separate.

## Measure

Use a disposable test environment with local sockets, subprocesses and
temporary storage. These are native tests with the user's permissions.
Use an absolute path for the output and a new directory for every run.
Use the offline test data instructions above to populate the temporary
release's Lib/test/data after verification. Cross-version
pickle tests discover other installed Python versions on PATH.

```sh
suite=tests/dogfood/cpython/native-suite.py
"$python" -I "$suite" --out "$work/all-$variant" --all --jobs 3
# Exercise the EncodingWarning checks separately. The runner records the flag.
"$python" -I -X warn_default_encoding "$suite" --out "$work/encoding-$variant" \
  --modules test.test_pathlib test.test_zipfile
```

For the wider local run, use a terminal and a disposable working directory.
The suite creates a temporary home for its workers and clears any custom
Python history path. Interactive tests should never append commands to a
developer's history file.
The CPU-enabled test_tools builds another interpreter with the original
configure arguments. For a JIT build its child processes also need LLVM 19
on PATH and the macOS SDK. The build script's own exports end when it exits.
When using ncursesw, set TERMINFO to that installation's database so
PyREPL and curses read the same terminal capabilities. Otherwise PyREPL
can read older macOS entries even while curses uses Homebrew's entries.
The extra resources include the ZIP64 regression that writes about 6 GiB.
Allow plenty of time and free disk space. Keep the memory budget off for
parallel workers. The smaller example above and this run are independent.

```sh
export TERMINFO="$curses/share/terminfo"
if [ "$variant" = jit ]; then
  export PATH="$JIT_LLVM_PREFIX/bin:$PATH"
  export SDKROOT="$(/usr/bin/xcrun --show-sdk-path)"
fi
"$python" -E -s "$suite" --out "$work/wide-$variant" --all --jobs 3 --timeout 900 \
  --resources xpickle,cpu,largefile,extralargefile,curses,decimal,subprocess,walltime
"$python" -I -m test --single-process -u curses --junit-xml "$work/terminal-$variant.xml" test_curses
```

The runner uses CPython's regrtest workers, with the xpickle resource
enabled by default. It records their original responses in workers.jsonl
and writes results.xml and summary.json. The module states are CPython's
own. Only named, successful, completed JUnit cases count as passes.
Skip events include skipped classes that have no individual case in JUnit.
An incomplete run exits nonzero, including when regrtest returns success.
The runner checks the release inventory and requires all 492 modules for
fullSuitePassed. Some tests target other operating systems or build modes.

On a host with enough RAM, check the large-object tests separately with
one worker. The default 360 seconds per module may be too short when
test_hashlib reads multi-gigabyte inputs under load. Keep a finite timeout.
GUI tests need a separate desktop because they can modify
the clipboard. They are disabled by default.

```sh
"$python" -I "$suite" --out "$work/large" --jobs 1 --timeout 900 --memlimit 13G --resources cpu \
  --modules test.test_colorsys test.test_dbm_gnu test.test_hmac test.test_tcl test.test_hashlib
```

The optional packages match CPython 3.14.6's Tools/requirements-hypothesis.txt
and the IANA 2020a snapshot in Lib/test/test_zoneinfo/data/zoneinfo_data.json.
Use tzdata 2020.1 only as a regression fixture. Changing time zone policies
can break these frozen examples with newer data. Use a disposable virtual
environment on macOS. The large buffer in test_binascii needs slightly
more than 4 GiB.

```sh
"$python" -I -m venv "$work/properties"
prop="$work/properties/bin/python"
"$prop" -I -m pip install --only-binary=:all: --require-hashes -r scripts/cpython-native64/test-requirements.txt
"$prop" -I "$suite" --out "$work/hypothesis" --jobs 1 --memlimit 5G --resources cpu \
  --modules test.test_binascii test.test_math_property test.test_zoneinfo
```
