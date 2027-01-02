# CPython's objects as a library

`build.sh <work folder>` compiles the parts of CPython 3.14.6 that make and use objects to `third_party/cpython/objects.wasm`, and
the integers alone to `integers.wasm`. It
downloads CPython's source and the wasi-sdk into the work folder, needs `python3.14` on the PATH, and takes about a minute with 4 cores (2 seconds the second
time). Why and what for: [ADR-0025](../../docs/adr/0025-cpython-objects-for-untyped-python.md).

| File | |
| --- | --- |
| `groupby.c` | CPython group and subgroup traversal with evaluator callbacks, built with `node scripts/cpython-objects/build-groupby.mjs <cpython-3.14.6> <wasi-sdk-29>` (append `--check` to verify) |
| `resolver.c` | IPv4 address and service conversion using the guest [resolver](../cpython-interpreter/resolver.c), rebuilt with `node scripts/cpython-objects/build-resolver.mjs <wasi-sdk-29>` (append `--check` to verify) |
| [build-fileutils.mjs](build-fileutils.mjs) | compiles the original POSIX root and normalization functions from `Python/fileutils.c` into an import-free Wasm module |
| `sre.c` | source bridge for the staged regular expression matcher, built separately with [build-sre.mjs](build-sre.mjs) |
| [build-frozen.mjs](build-frozen.mjs) | Derive the frozen module registry and alias sources from the pinned CPython tree with `node scripts/cpython-objects/build-frozen.mjs <cpython-3.14.6> [--check]`. |
| `objects.c` | the start of the library, and what compiled programs call beside CPython's own API |
| `math.c` | Python object callbacks for the original math and statistics routines. Rebuild with `node scripts/cpython-objects/build-math.mjs <cpython-3.14.6> <wasi-sdk-29>` or append `--check` to verify the generated module. |
| `integers.c` | CPython's `longobject.c`, and the calculations with integers of any length that compiled programs call |
| `alone.c` | what `integers.c` needs of CPython in `integers.wasm`: memory, exceptions and the text of digits |
| `functions.c` | the built-in functions, without those that need the interpreter |
| `replacements.c` | functions that take the place of CPython's, because theirs would bring in the interpreter, files or threads |
| `exports.txt` | the functions that a program can call |
| `undefined.txt` | what `longobject.c` mentions and no integer comes to: they are not in `integers.wasm` |
| `absent.txt` | parts that no program needs: a reference to them is null |

The file keeps its symbols and relocations, so that the compiler can take only what a program uses (`src/link/library.ts`).
A function that is new in `exports.txt` can be called from `packages/frontend-python/src/objects/` at once.

## Bisection

Run `node scripts/cpython-objects/build-bisect.mjs <cpython-3.14.6> <wasi-sdk-29>`
from the repository root. Append `--check` to verify the generated kernel.
The build checks both the C source and its Argument Clinic header. It compiles
the original left and right searches and the four method implementations.
The WebAssembly imports are limited to seven evaluator callbacks. Python
objects stay in the current call frame, including across nested searches.
Comparisons use CPython's generic branch so the evaluator can perform the
reflected operation and convert the result to a truth value. The emitted
program has no dependency on these compiler callbacks.

## File modes

Run `node scripts/cpython-objects/build-stat.mjs <cpython-3.14.6> <wasi-sdk-29>`
from the repository root. Append `--check` to verify the generated kernel.
The build pins `Modules/_stat.c` and compiles its method table, permission
formatting and `stat_exec` against WASI's `sys/stat.h`. The bridge in `stat.c`
accepts an unsigned 32-bit mode after Python index conversion. The evaluator
loads the constants as signed C longs, including `SF_SETTABLE`.

## Instruction metadata

Run `node scripts/cpython-objects/build-opcode.mjs <cpython-3.14.6> <wasi-sdk-29>`
from the repository root. Append `--check` to compare against the checked-in
object without writing it. This build verifies the input hashes, extracts
CPython's C predicates and stack calculation, and checks that the resulting
Wasm object has no imports. The module descriptions and operand names
come from the corresponding C tables. Regenerate the three original Python
modules from the bundled archive with `node scripts/build-python-library.mjs`.
