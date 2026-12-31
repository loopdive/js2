---
id: 10574
title: "Python runtime: embed 64-bit CPython alongside js2 AOT functions"
status: in-review
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
language_feature: python
goal: npm-library-support
related: [9928, 10323]
---

## Problem

The native translation of the WASI interpreter still uses 32-bit guest
pointers. CPython's test_hmac includes three bigmem cases that need two
objects of 4 GiB plus five bytes each. A native host with 64-bit objects
can run the original tests alongside Python functions compiled by js2.

## Implementation Plan

Build an explicit native extension of the existing Python AOT workflow
using the IR path and Clang. Bind typed exports to CPython's C API,
reject unsupported interfaces and keep the guest targets unchanged.
Use a pinned original Lib and the same result accounting for focused
native tests. Record the platform and execution mode separately and
require a deliberate choice of memory budget for bigmem cases.

Extend the native ABI to the normal quantile accelerator. In
scripts/cpython-native64/statistics.mjs, select the original function
from the pinned statistics.py syntax tree. Supply its double ABI and
three math bindings to the existing programOf and linear IR backend.
Share one module descriptor in src/native/python-bindings-c.ts with
colorsys and keep locking, error handling and storage in python-library-c.ts.
Require an exact source digest, correct positional arguments, both
tails and central values, matching exceptions, concurrent calls, and
the same official test_statistics inventory as stock CPython. Compare
the original C implementation separately from the native js2 build.

## Implementation and checks

The explicit macOS target in scripts/cpython-native64 compiles the seven
functions in the bundled original colorsys.py and registers a built-in
module with CPython's C API. Check the source text and emitted signatures
before linking. Share the exception report decoder with native programs.
The standard interpreter handles hmac.py and the original C dependencies.

The ARM64 -O3 build passed 7/7 test_colorsys cases and 145/145 test_hmac
cases with -M 9G. Without a memory budget, the same test inventory yielded
three skips. The check rejects an incomplete run even if libregrtest exits
successfully. A comparison of 35,000 float calls against the original
source found no value differences in the sampled color domain.

Five project tests passed, including a compiled function call after a
raised exception. Typecheck and the budget, coercion, oracle and dead
export checks passed. The native interface is limited to doubles and
triples. Keep WASI and native CPython results separate.

The linker selects the configured 3.14 or 3.14t ABI. With the GIL
disabled, a PyMutex protects the call and the copy of the native result
or error. Python object construction happens outside this lock. The
threaded check makes 40,000 calls and raises 400 exceptions across
eight workers. A separate check reenters the module from a Python
exception constructor. The standard, JIT and free-threaded ARM64 builds
each passed the same 152 official colorsys and hmac tests with -M 9G.

The Linux ARM64 linker exports symbols from the whole CPython archive
to its shared extensions. The macOS linker retains the existing flags.
The same native calls now work across independent interpreter locks.
Keep each interpreter's module dictionary local. Share only native
scratch storage and guard it even on GIL-enabled builds. The standard,
JIT and free-threaded builds passed the concurrent check with eight
subinterpreters, each running all seven upstream colorsys cases.

In the Linux container the HMAC worker reached the memory limit even
at 17 GiB. The optional split-bigmem check bounds argument lifetimes
with four invocations of the original runner. The 12 GiB container
passed all 152 names with zero skips and a peak below 8.1 GiB. The
same inventory is mandatory in both modes.

## Debug builds and introspection

Read the ABI suffix and the Linux shared-library setting from pyconfig.h.
Keep a visible main frame for GDB in shared debug builds. On Linux ARM64,
56 of 57 official GDB cases passed. The same py-print case was skipped by
both the js2 executable and the original CPython debug executable.

Reuse the parsed parameter list for keyword binding and CPython's text
signature. Compare all seven signatures and docstrings with the original
source in the runtime test. The standard, free-threaded and JIT builds
passed this check on macOS ARM64. The standard build passed the 362
inspect cases and all 152 colorsys and hmac cases with split bigmem.

## Original statistics accelerator

CPYTHON_STATISTICS=python adds the original normal quantile function to
the Python IR build. Keep the upstream C accelerator as the default. A
single descriptor now generates both native modules, signatures and
registration. Positional calls use METH_FASTCALL and the same lock as
colorsys. Reject a mismatched release and duplicate modules.

On macOS ARM64, both configurations passed the same 400 statistics,
362 inspect and seven colorsys cases. The Linux ARM64 JIT build with
the Python accelerator passed the same three modules. A separate call
profile of test_inv_cdf and test_quantiles counted 1,048,945 calls into
the selected accelerator in TestNormalDistC and zero calls in the pure
Python class.

The original js2 logarithm accounted for all 27 rounding differences
among 11,090 quantiles. Replacing just the log results in an independent
reference calculation reproduced every value. Bind the native module's
logarithm to the system libm through the existing host linker. Require an
explicitly selected library, known symbol and matching double signature.
Leave the shared math implementation and Wasm targets unchanged.
The same 11,090 quantiles now match the interpreted Python function on
macOS and Linux ARM64. Keep regression inputs in both tails.
