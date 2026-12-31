---
id: 10623
title: "Python AOT: compile CPython BytesIO and quoted-printable streams"
status: in-review
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10235, 10242, 10617]
# Verbatim upstream sources include Lib/string/templatelib.py and all of
# Lib/dataclasses.py. Keep the latter in one generated file for byte checks.
loc-budget-allow:
  - src/stdlib/generated/python-library.ts
  - src/stdlib/generated/python-dataclasses.ts
  # Original Lib/threading.py plus its contextvars.py dependency.
  - src/stdlib/generated/python-threading.ts
  # Hash-checked originals for logging, traceback and their Python dependencies.
  - src/stdlib/generated/python-logging.ts
  # Original importlib source, including the complete _bootstrap_external.py.
  - src/stdlib/generated/python-imports.ts
  # Original locale.py, subprocess.py and selectors.py on the WASI target.
  - src/stdlib/generated/python-processes.ts
---

## Problem

The staged frontend can evaluate four byte helpers in quopri but cannot
encode or decode a message. The optional binascii import binds a missing
module and the streams needed by the original Python code are unavailable.

## Plan

Compile the original CPython 3.14.6 memory stream classes from the
repository's source archive. Support integer indices, read and write,
seek and truncate, iteration and readinto. Run the original quopri module
with these streams on both standalone backends. Check against CPython,
separating focused method probes from whole-module results.

## Implementation

The generator pins the two source files by digest and selects the
memory streams without the IOBase finalizer. The evaluator handles
bytearray deletion, index lookups and unsigned byte casts. The resize
check follows aliases in active frames, modules, containers, bound methods,
defaults and sequence iterators. Live exports raise BufferError. Pending
operands, opaque iterators and possible cycles can still stop compilation.
Forward and reverse buffer iterators share the live indexing logic. The
original memoryview test helpers also use lazy filter with a null predicate. The original
quopri implementation handles missing binascii through ImportError.

The same source archive supplies TextIOBase, IncrementalNewlineDecoder,
TextIOWrapper and StringIO. Both stream families belong to _pyio. The io
module re-exports the binary classes so pickle records their defining
module. CPython can then restore the Python dictionary state for BytesIO.
Its C implementation expects a different format. The compiler uses
CPython's pickle and _compat_pickle sources, selected copyreg helpers
and the struct facade with staged binary operations.

The assertion driver covers 29 PyBytesIOTest methods, all 36 PyStringIOTest
methods, 11 PyStringIOPickleTest methods and nine quopri methods. These
are individual probes. Full upstream runs still need the CPython runtime.
The regression tests cover view release, newline handling across one-byte
chunks, codec output and binary records. Stream checks exchange protocols
2 through 5 with CPython and preserve position and instance attributes.
The original operator module and copyreg's reducer for complex values
now run in staged evaluation. The F and D fields in struct pack real
and imaginary components individually with the selected endianness.
The same source version supplies elementary complex arithmetic.
Arbitrary object reducers remain open.

## Runtime-dependent complex components

Clang builds the CPython arithmetic both for constant evaluation and
as relocatable functions. Both use separate floating-point operations
without contraction. The runtime keeps two floats per complex number
across branches and loops. Only the reachable C functions and their
data are linked. The shared object reader resolves same-named local
libm routines by symbol. Python and PyTorch code share the allocator.

The original test_boolcontext and test_truediv methods ran with seeded
random operands on WasmGC, linear Wasm and native ARM64 with Clang -O3.
These are isolated methods using an assertion driver. The caller ignores
the result of assertClose, whose early returns can carry a boolean while
the other path returns None. A discarded function call still evaluates
the return expression and its side effects. Consumed mixed return
values still need a representable join.

## Unicode literals and codecs

Complete the text input used by complex() and the escape codecs. Build
the Unicode tables and their query functions from the same CPython
release. Check the property and method checksums in test_unicodedata
for the BMP and the entire code space. Test named escapes independently
of unicodedata.lookup, which also accepts named sequences. Preserve the
distinction between an immutable string payload and subclass attributes.
Exercise the original methods in test_ucn, test_unicodedata and
test_codecs on both Wasm backends and on native ARM64.

The evaluator needs the strings at compile time. Warning delivery for
invalid escape sequences and codecs with custom error handlers remain open.

## Warning filters and byte escape codecs

Use the warning machinery in CPython 3.14.6's _py_warnings.py with
per-evaluation state, compiler source locations and redirected stderr.
Cover the constructor, deprecated subclass hooks and both escape codecs.
Check the first invalid escape after successful decoding and the absence
of partial warnings after an exception. Share the string and byte
interpolation parser and keep bytes and Unicode bounds distinct.
Run the warning regressions on both staged Wasm targets. Count isolated
upstream method bodies separately from full CPython unittest runs.

### Inspecting warning wrappers

Keep cells shared across sibling functions and expose them through
`__closure__` so the CPython deprecated-wrapper test can inspect retained
objects. Verify empty cells, nonlocal writes and deletion, function
metadata, code replacement and explicit exec namespaces against CPython.
Check the original methods in test_scope, test_funcattrs,
test_keywordonlyarg and test_warnings separately from the full modules.

### Unpacking and exception groups

Compare PythonSession with every prompt in the original test_unpack and
test_unpack_ex doctest strings. Keep those prompts separate from unittest
method counts. Test iterator consumption, subscript expansion, class
arguments, comprehension scope, implicit and explicit exception chaining
and nested group splitting on both Wasm targets. See
issue-10623-python-unpacking.test.ts.

### Byte searches in evaluated programs

Known `bytes` and `bytearray` values share bounded search, counting,
membership, prefix and suffix tests, partition, replacement, trimming
and splitting. An empty needle can match at the end but cannot match
past it. Long needles use Knuth–Morris–Pratt in either direction, so a
repeated prefix cannot cause a quadratic scan. Binary splitting treats
only ASCII whitespace as a separator. A temporary buffer export lasts
through a Python `__index__` callback and ends even if the callback raises.
The immutable sequence base shared with `str` lets a `bytes` subclass
override methods and get plain bytes back from inherited operations.

Exercise both Wasm backends with the byte-search tests, including a
periodic needle, a non-contiguous memoryview, mutated buffers, empty
matches, overlapping separators and a subclass. Check the original
`test_bytes` and `test_memoryview` modules separately in CPython.

### Template strings

The generated library table grows by 36 lines for the unmodified
string/templatelib.py and its module name. Verify it by regenerating
with node scripts/build-python-library.mjs --check.

Load the original string/templatelib.py and preserve the class aliases in
the contextlib generator. Reuse the field parser and exercise conversion,
scope, mixed literals, error messages and suspension on both Wasm targets.
Compare test_tstring and test_string.test_templatelib methods with the
original TStringBaseCase helpers. Keep those results distinct from
module runs in the embedded and native interpreters.

### Generic aliases and type parameters

Keep the parameter scope separate from ordinary locals. Share subscription,
specialization and origin lookup across the evaluated backends. Exercise
recursive aliases, delayed bounds, shadowing and class methods in
issue-10623-python-generics.test.ts. Compare isolated methods from
test_genericalias, test_type_aliases, test_type_params and test_funcattrs
separately from complete CPython module runs. The staged evaluator still
needs the regular expression engine and further typing APIs for full imports.

### Suspended functions in evaluated programs

Use one frame driver for generators, coroutines and asynchronous generators.
Exercise delegation, early exit, exception state, reuse and partial evaluation
in issue-10623-python-coroutines.test.ts on linear and WasmGC. Check the
original CPython test_coroutines and test_asyncgen modules separately from
isolated method bodies. Record a module skip when the guest lacks sockets.

### Structural matching in imported Python code

The match statement in traceback.py requires sequence, class, mapping
and value patterns with guards. Reuse the staged branch and scope logic
for captures, and CPython's collection classes for mapping and sequence
wrappers. Check both Wasm targets with issue-10623-python-patterns.test.ts.
Report isolated test_patma methods separately from the unmodified
unittest module. Direct imports still need _io or _opcode depending on
the library resolver.

### Binary strings and Unicode streams

Compile the six unmodified CPython 3.14.6 UTF-16 and UTF-32 modules from
the interpreter archive. Check their source hashes when regenerating the
library. Verify stream state across arbitrary byte splits and byte orders,
BOM handling, errors and byte offsets. Share index checks and result
construction across binary search, ASCII methods, translation and hex.
Compare issue-10623-python-binary-codecs.test.ts on linear and WasmGC with
32-bit CPython. Track isolated test_bytes and test_codecs methods separately
from the full modules. Adjacent escaped surrogate code points remain open.

### Introspection and object lifetimes

Use CPython 3.14.6's ASDL and original ast.py and annotationlib.py.
Share ownership tracing between weak references and buffer exports. Test
mixed slot inheritance, mangling, lifetime after deletion, AST locations,
literal rejection, visitors and ForwardRef on both standalone backends in
issue-10623-python-introspection.test.ts. Record import diagnostics separately
from execution of official tests. Deferred annotations, callback delivery,
cyclic garbage collection and the rest of the syntax tree remain open.

Use CPython's five original re modules with its C validator and matcher in
the staged evaluator. Verify names, groups, backtracking, empty matches,
templates, bytes and Unicode against CPython. Reuse this implementation in
warnings. Exercise native word views and the memory cost of building large
character sets and patterns. Check the read-only source streams and iterator
operations required by tokenize. Record remaining import failures separately
from execution on each backend.

Use CPython's original dataclasses module and the inspect and collections
helpers it needs. Exercise descriptor binding, slots, generated methods,
source encoding, traceback links and context managers on both backends.
Verify complete test modules with the upstream unittest loader and compare
all outcomes against a single-target CPython report, retaining duplicate
test IDs. Refusals and incomplete modules must remain visible.

Measure imports of the unmodified test modules separately from running
their suites. Use the original threading, contextvars, logging, sysconfig
and importlib modules where possible. Keep the WASI target single-threaded.
Attempts to launch a worker must fail without executing its target. Check
the ordering and lifetime of weak references and shutdown handlers, changes
to execution contexts, and handling of exception notes in descriptor hooks.
Compare the filesystem codec, source descriptors and calendar conversions
on both backends. Only supplied source files are visible to the evaluator.

### Binary buffers and direct suite results

Use the original CPython binascii functions for hex, Base64, quoted-printable,
UU and checksums. Share the standalone Wasm loader with the regular expression
engine. Use a single native field conversion for struct and memoryview,
including multidimensional views and writes through exported array storage.

The CPython 3.14.6 reference comparison before shaped views covered 492
test modules. Of 124 imports and 72 complete references, 27 modules with
396 test executions passed on both backends. The binascii suite passed 76
of 93, with 17 skipped. The quopri suite passed nine of eleven, with two
skipped. Neither counts as a complete module. The 984 supplemental codec
comparisons are separate. The focused Base64 API classes passed 35 cases
with shaped views. The full module still needs temporary files and subprocess
support. A successful import alone never counts as a passing suite.
