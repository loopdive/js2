# CPython runtime and standard library tests

`pnpm -s run test:cpython` runs the upstream tests inside js2's embedded C
interpreter. The Wasm target uses a fresh instance per module. The native
target lowers the same snapshot with js2's LLVM backend and Clang, then
starts a fresh process per module. Both see the WASI build of Python and
its private filesystem, including a writable `/tmp`. The native processor
does not change Python's platform or enable host sockets or subprocesses.

These results measure the C runtime and the Python it **interprets**.
Direct Python AOT coverage is a separate measurement. The host Python
installation plays no part in this run.

## Run

Use the [CPython 3.14.6 release archive](https://www.python.org/ftp/python/3.14.6/Python-3.14.6.tar.xz)
matching `scripts/cpython-interpreter/build.sh`. Its SHA-256 digest is
`143b1dddefaec3bd2e21e3b839b34a2b7fb9842272883c576420d605e9f30c63`.
Extract the complete Lib directory, including non-Python data files.
The runner checks the paths and bytes of all 2,411 files. It ignores
`__pycache__` directories and adds the platform modules from the bundled
interpreter. No upstream source or fixture needs editing.

```sh
mkdir -p .tmp
tar -xJf Python-3.14.6.tar.xz -C .tmp Python-3.14.6/Lib
lib=.tmp/Python-3.14.6/Lib
pnpm -s run test:cpython "$lib" test.test_bool test.test_unary test.test_colorsys test.test_bisect test.test_heapq
pnpm -s run test:cpython "$lib" --all > .tmp/cpython.jsonl
```

By default both targets run. Use `--target wasm` or `--target native`
for one. Native compilation needs Clang and can take several minutes.
`--timeout-ms` sets the limit for each guest invocation, including discovery.
The default is 60,000 ms. Compilation is outside that limit.

The runner uses the compiler's bytecode cache for loaded frozen modules.
CPython's source loader compiles the corresponding installed sources without
executing them again. As in a compiled program, only the cached files enter
the snapshot. The test sources and the guest's import state are unchanged.

## Bytecode writes

The JSON field `writeBytecode` records the interpreter's actual startup
policy during test discovery. Compare runs with the same setting. To
exercise CPython's normal file cache in the writable guest directory,
use a separate work folder and the unmodified test modules.

```sh
work=$(mktemp -d)
JS2_PYTHON_WRITE_BYTECODE=1 bash scripts/cpython-interpreter/build.sh "$work" --test-modules
pnpm -s run test:cpython "$lib" --test-modules "$work/test-modules" test.test_import test.test_importlib
```

Omit the environment variable when rebuilding for the default policy.
The [build instructions](../../../scripts/cpython-interpreter/README.md#caching-modules-created-at-run-time)
describe which files can be cached.

## Direct Python compilation

Generate a single-target reference report using the verified Lib tree. Run
the same modules using the Python frontend, once per standalone backend.

```sh
pnpm -s run test:cpython "$lib" --target wasm test.test_abc test.test_keyword test.test_utf8source > .tmp/reference.json
pnpm -s run test:cpython:aot "$lib" .tmp/reference.json --backend wasmgc
pnpm -s run test:cpython:aot "$lib" .tmp/reference.json --backend linear
```

Both drivers change to a private writable `/tmp` before importing the test
module. Each direct compilation starts with a fresh filesystem. Supplied
source files stay read-only and no files are created on the host.

Append module names to select a subset of the report. Each selected reference
module must have discovered and passed at least one test with no skips or other
outcomes. A partial reference cannot establish parity. The direct driver
uses CPython's original unittest loader, suite, case and result modules and
loads the entire selected test source. It runs each compiled artifact on its
own and writes one JSON record per module, including a digest of the original
source bytes. A nonzero exit indicates a refusal, an incomplete result, or a
runner error. A pass requires the same test IDs with the same multiplicities
and matching discovery, execution and success counts. This preserves repeated
IDs produced by class factories in test_abc. The direct target uses _py_abc
for both factories because the optional C accelerator is unavailable.

The direct runtime identifies itself as `js2`. For a separate, supplementary
run, pass `--include-cpython-only` to `test:cpython:aot`. The driver temporarily
makes `test.support.cpython_only` an identity decorator during the subject
import, including its transitive imports. It restores the decorator before
discovery. This enables extra tests without changing `sys.implementation`,
the source files, other skip conditions or the ID comparison. Rows from
this run carry `includeCPythonOnly: true`. Report these separately. For
example, the ordinary `test.test_enumerate` result stays incomplete with
14 implementation-specific skips even when the supplementary run passes.

Known operations can run during staging. The counter measures successful
execution through the direct compiler and cannot establish how much work
remains in the emitted Wasm. Keep import-only probes, individual extracted
methods and CPython interpreter results separate from these records.

## Offline data for test_hashlib

Eight cases use CPython's `test.support.open_urlresource`. Supply the
[Python project's test data](https://github.com/python/pythontestdotnet/tree/a226968296ab3054903aa4d0b453714310ebf3e7/www/hashlib)
to populate the guest's `test/data` cache. The runner verifies the names
and contents of the eight files separately from the release tree. It
checks regular files outside `__pycache__` in both directories and rejects
missing, modified or extra files in that set. Keep the two directories separate.

```sh
rev=a226968296ab3054903aa4d0b453714310ebf3e7
curl -fsSL "https://codeload.github.com/python/pythontestdotnet/tar.gz/$rev" -o .tmp/testdata.tar.gz
data="pythontestdotnet-$rev/www/hashlib"
tar -xzf .tmp/testdata.tar.gz -C .tmp "$data/"
pnpm -s run test:cpython "$lib" --hashlib-data ".tmp/$data" --timeout-ms 900000 test.test_hmac test.test_hashlib
```

The report records `hashlibData`. With the option omitted, the offline
guest has no cached download and CPython skips the eight cases.

## Threaded interpreter with C test libraries

Use Python 3.14 on the build machine and a work directory without spaces.
The build uses WASI SDK 29 and Clang's `wasm32-wasip1-threads` target.
It builds the [C test modules](../../../scripts/cpython-interpreter/test-modules.txt)
as separate `.so` files alongside `interpreter.wasm` and its matching
`interpreter-library.json.br` under `threaded/`. It caches CPython's threaded
objects separately in `interpreter-threads/` and leaves the bundled
interpreter unchanged.

```sh
work=$(mktemp -d)
bash scripts/cpython-interpreter/build.sh "$work" --threads
pnpm -s run test:cpython "$work/cpython-3.14.6/Lib" --test-modules "$work/threaded" \
  --target both --timeout-ms 240000 test.test_ssl test.test_hmac test.test__interpchannels test.test_ctypes
node --import tsx tests/dogfood/cpython/streams.mjs "$work/threaded" both
```

The last command checks blocking guest I/O, wakeups and timeouts separately.
These regression tests never count toward CPython's totals. Run it
independently when the CPython command exits with incomplete coverage.

The separate `--interpreter` option accepts prelinked builds with the
same CPython version and js2 Python ABI.
The `prelinked` field identifies both files by their SHA-256 digests.
The `testModules` array lists only dynamically loaded extensions.
A prelinked interpreter loads no side modules.

For WASI threads, the Wasm runner gives each invocation a fresh shared
memory and starts each pthread in another instance with the same heap.
The timeout covers all these workers. A worker trap fails the invocation
even if Python is blocked in a join. The native backend runs these
threads with pthreads. CPython's own WASI skips still apply.

## CPython's C test modules

The normal build excludes CPython's test extensions. To run cases that
require them, build a separate interpreter with WASI SDK 29. This step
needs Python 3.14 on the build machine. Use a work directory without
spaces and pass the resulting test directory to the runner.

```sh
work=$(mktemp -d)
bash scripts/cpython-interpreter/build.sh "$work" --test-modules
pnpm -s run test:cpython "$lib" --test-modules "$work/test-modules" \
  test.test_pkgutil test.test_bytes test.test_traceback test.test_descr
```

The build and runner share [the test extension list](../../../scripts/cpython-interpreter/test-modules.txt).
Rebuild when the list changes. CPython's `Modules/Setup.stdlib.in` supplies the sources for
`xxsubtype` (C subclasses in `test_descr`), the limited API examples (`xxlimited`, `xxlimited_35`)
and `_xxtestfuzz`. The build also records the C callback declarations in `_ctypes_test`.
The runner links each library before startup and installs the original
`.so` bytes for CPython's extension loader. Both targets share one snapshot and the same
skip, failure and timeout rules. An incomplete build fails before discovery. The report's
`testModules` list is empty for ordinary runs.

The `--test-modules` build runs one guest thread on both targets. Rebuild the test modules
when the interpreter's thread configuration changes. Older builds of
`_testinternalcapi` can wait for workers that the guest cannot start and
stop the guest. CPython guards three tests with `Py_CAN_START_THREADS`
in `Modules/_testinternalcapi/test_critical_sections.c`. In this build
`test_critical_sections_gc`, `test_critical_sections_stw` and
`test_critical_sections_threads` are absent from discovery. They remain
uncovered and contribute neither passes nor skip events.

## Read the results

The guest uses CPython's `libregrtest.findtests` and checks its inventory
against the release's 492 module names, including split packages. Each
selected module runs through `unittest.TestLoader.loadTestsFromModule`
and a subclass of CPython's `RegressionTestResult`. This preserves
`load_tests`, fixtures and skips. Some tests store an interpreter number in
`self.id`. In that case the result collector gets the successful test's ID from the class method.
It still counts only cases reported to `addSuccess`. The driver does not run regrtest's
process controller, resource options or environment checks.

Progress goes to stderr. Stdout has one JSON line per target. Each row
holds the successful case IDs and any failure, error, skip, expected
failure or unexpected success events. Multiple subtests may fail in one
case. Class fixtures may fail before any case starts. Only
`addSuccess` contributes to the passed count. A module that skips at
import, crashes or times out has no completed case report. Its unknown
case count is absent from the totals. Avoid inferring a suite-wide pass
rate from the cases that returned results.

The command exits successfully only if every selected module ran at least
one case, all discovered cases ran and passed, and no other outcomes
occurred. A subset can set `selectedPassed`. Only a successful run of the
entire pinned inventory can set `fullSuitePassed`.
