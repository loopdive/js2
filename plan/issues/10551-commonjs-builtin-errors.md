---
id: 10551
title: "Distinguish unknown node: requests from missing CommonJS files"
status: done
completed: 2026-12-30
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8815, 10422, 10436, 10547]
---

# Builtin errors in CommonJS

Node v24.24.0 distinguishes an unknown node: builtin requested through
require from a missing file. The same unknown name passed to require.resolve
has a different error. A real builtin absent from the compiled library
must not be treated as an invalid name.

## Implementation Plan

- Compare native Node, WasmGC and Linear at the call site. Preserve effects
  and check unused branches, shadowed names, node:internal and a missing
  package. Check names with embedded NUL at the beginning, middle and
  end using parallel/test-require-nul.js. Keep computed requests with no proof visibly unsupported.
- Share the distinction with the Node test graph. Exercise the original
  parallel/test-require-node-prefix.js with the preceding cache work.
- Check unchanged programs and measure the cost of the new classification.

## Result

The linker classifies invalid requests at build time. The compiler and
the Node test graph use the same code to construct each fresh guest
error at the call site. Unknown node: names use ERR_UNKNOWN_BUILTIN_MODULE
for a load and MODULE_NOT_FOUND for a lookup. An empty id is a TypeError
on load. NUL in a filename cannot match a file and is retained in the
diagnostic. A recognized but unavailable builtin still counts as missing
in the test graph, as does an unresolved ES import.

In the Node v24.24.0 checkout pinned by scripts/node-tests/pin.json,
parallel/test-require-node-prefix.js originally failed on both WASI
backends with MODULE_NOT_FOUND instead of ERR_UNKNOWN_BUILTIN_MODULE.
The unmodified prefix and NUL tests passed on both WasmGC and Linear
using the nested project root and total memory input from PR 10305.
The project runner measured pass for the original prefix, NUL, cache
and process tests, with no unverified entries in those four rows.

On workerd 2026-12-23 with no_nodejs_compat and the compact HTTP loader
of task 10545, both backends matched Node for all eleven requests. The
comparison used the first line of errors and guest-root normalization.
After four caught request errors the same handler returned count 3.

The request dispatcher now has a single emission path. A control
command remained byte-identical on both backends. For an unchanged
CommonJS graph with 17 files, two compiler import orders and 50 pairs
of 50 resolutions gave median after/before ratios of 1.009 for thread
CPU and 0.971 for elapsed time. The sample is noisy.

Fourteen focused tests and 194 regression tests passed. Type checking,
lint, LOC and function budgets, dead exports and the compiler boundary
inventory passed. Test262 was not run locally.

This work covers statically established requests. The build host
identifies builtin names. The lookup stack records the immediate file.
Full parent chains and runtime discovery of computed file names remain
open. The full test-require-resolve.js graph still reports missing
module and computed requests.

Regression coverage for unknown built-ins and missing files in errors.cjs lives in `tests/issue-10547-commonjs-cache.test.ts`.
