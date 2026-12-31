# Native CPython with js2 library functions

This opt-in macOS or Linux build links CPython 3.14.6 and a js2 AOT module into
`python3.14-js2`. CPython owns the 64-bit objects, imports, extension
modules and interpreter. The js2 Python frontend reads the bundled
original `colorsys.py` and sends its functions through the IR, linear
backend, LLVM and Clang. A built-in module exposes them to CPython. Its
docstring, public names and constants come from the original module
prelude. The build rejects a different copy of `colorsys.py`.

This is a native process with the current user's filesystem, network
and process permissions. Use trusted code. The WASI test targets and
their isolation are unchanged. Keep native CPython results separate
from both WASI and direct AOT results. In particular CPython executes
`hmac.py` and loads its original C modules.

## Build from a clean source release

Use an out-of-tree static build with OpenSSL and the test modules
enabled. On Apple Silicon with Homebrew OpenSSL, run the following from
the repository root. Start in an empty work directory outside the checkout.

```sh
work=$(mktemp -d)
src="$work/cpython-3.14.6"
build="$work/build"
curl -fsSL https://codeload.github.com/python/cpython/tar.gz/refs/tags/v3.14.6 -o "$work/cpython.tgz"
echo "7f77ccf3613ddadc74dfb8d6f8082581a8835115a25e1307d189f03aa750893e  $work/cpython.tgz" | shasum -a 256 -c - &&
  tar -xzf "$work/cpython.tgz" -C "$work"
mkdir "$build"
(
  cd "$build" &&
  CC=/usr/bin/clang CFLAGS="-O3 -DNDEBUG" "$src/configure" --prefix="$work/install" \
    --with-openssl="$(brew --prefix openssl@3)" --with-openssl-rpath=auto --without-ensurepip &&
  make -j3 OPT="-DNDEBUG -O3"
)
CC=/usr/bin/clang node --import tsx scripts/cpython-native64/build.mjs "$src" "$build"
"$build/python3.14-js2" -IBS -c 'import colorsys, sys; print(sys.maxsize, colorsys.rgb_to_hsv)'
```

Leave the executable in the build directory. CPython uses its
`pybuilddir.txt` to locate the shared extension modules.

## Select the statistics accelerator

The default `CPYTHON_STATISTICS=c` keeps the original CPython extension.
Set `CPYTHON_STATISTICS=python` for the js2 implementation of
`_statistics._normal_dist_inv_cdf`. The build reads the original
`Lib/statistics.py` from the 3.14.6 tree and checks its SHA-256. It
selects the unmodified function body in the Python syntax tree and adds
the accelerator's double signature, positional argument rule and domain
check. The existing math builtins supply fabs, log and sqrt. Other
statistics functions still execute in CPython.

```sh
export CPYTHON_STATISTICS=python
node --import tsx scripts/cpython-native64/build.mjs "$src" "$build"
"$build/python3.14-js2" -IBS -c 'import _statistics as s, statistics as m
assert s.__spec__.origin == "built-in"
assert m._normal_dist_inv_cdf is s._normal_dist_inv_cdf'
"$build/python3.14-js2" -IBS -m test -j1 -u cpu test_statistics test_colorsys test_inspect.test_inspect
```

The native executable registers the selected accelerator before the
interpreter starts. It rejects a duplicate static module. The build
never substitutes a different implementation on a compilation failure.
CPython's test_statistics imports both the pure Python implementation
and the selected accelerator. Run the stock interpreter from the same
build directory separately to compare with the original C extension.
Only the native statistics build binds the logarithm to the system libm
used by CPython. The frontend keeps the Python domain checks. The native
linker checks the name and double-to-double signature before calling log.
The C accelerator may round differently from the Python implementation.

For Linux ARM64 use CPython built with Clang and the matching
development headers for its extension modules. Omit the Homebrew flags
when using the system OpenSSL. Set `CC=clang-16` for both configure and
the js2 build. The ELF linker exports the executable's symbols and keeps
all of libpython so dynamically loaded extensions can use the full API.
Both platforms derive the ABI suffix from the build's pyconfig.h,
including `t` for free threading and `d` for a debug build.

On Linux, `--enable-shared` instead links the matching libpython shared
object with a runpath relative to the launcher. Keep the library and
its versioned symlink beside the executable in a trusted directory.
The debug container uses this configuration so GDB can see CPython's
local symbols even though the js2 Linux launcher is stripped.

## Check the runtime

On a machine with headroom for two concurrent allocations of 4 GiB
plus five bytes each, explicitly enable CPython's 9 GiB test budget.

```sh
"$build/python3.14-js2" -IBS tests/dogfood/cpython/native64.py --bigmem --xml "$work/results.xml"
```

The check requires 7 successes from `test_colorsys` and 145 from
`test_hmac`. Without a memory option the three large-object cases
normally skip and the check reports an incomplete run. The runner
checks the exact inventory and writes all JUnit suites to one file.
Use `-IBS -m test` on the same executable for other upstream tests.

Use `--split-bigmem` in a memory-limited container. CPython's 9 GiB
threshold selects large cases but does not limit actual peak memory.
Mock arguments can keep previous multi-GiB allocations alive. The split
run uses CPython's filters to run the regular cases together, then each
large case in a fresh process. Both modes require identical case names.

## Current interface

For colorsys the compiler uses each Python declaration for both keyword binding and
`inspect.signature`. The runtime check compares the public exports and
all seven signatures and docstrings with the original `Lib/colorsys.py`.

The binding accepts three arguments convertible to double and returns a
float or a triple of floats. Each interpreter has a separate module
dictionary. The pure functions share a native instance with no retained
Python objects. A PyMutex protects its result slots and error buffer,
including across independent interpreter locks. Argument conversion and
exception construction happen outside the lock so Python can reenter
the module. The runtime check runs the seven upstream colorsys tests
in each of eight subinterpreters and exercises concurrent results and
exceptions. These repetitions add no new cases to the release inventory.

Arguments outside the documented color ranges,
integers outside the typed frontend's exact range, custom arithmetic and
numeric result types other than float can differ from interpreted Python.
The js2 module still uses 32-bit linear memory for its own data. Only the
CPython runtime holds the multi-gigabyte objects.
