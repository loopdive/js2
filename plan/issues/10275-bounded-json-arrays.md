---
id: 10275
title: "Bound the size of CommonJS JSON array initializers"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: fix
area: compiler
goal: npm-library-support
related: [8815, 4299, 10268]
---

## Reproduction

The jsdom dispatcher reaches tr46's mappingTable.json with 9,262 rows.
An isolated diagnostic with the private filesystem and UTF-16BE support
emitted a 34,009,523-byte module. The largest loader (index 24841) had
9,266 locals and 1,794,995 bytes of Wasm. Node 25.9.0 on ARM64 measured
98,456,872 bytes of Liftoff code for that one function and aborted at
module initialization. The engine allows at most 64 MiB per body.

## Implementation Plan

- Change only the JSON expression used by jsonLoader in
  src/cjs-module-loader.ts. Keep the existing lazy, cached module value.
- In src/shared/json-initializer.ts, split large arrays into bounded literal
  initializers. Write into a dense array by index to avoid user-defined
  array methods and inherited setters. Preserve JSON numbers including
  negative zero and overflow, and handle __proto__ as a data property.
  Invalid input must still throw when the module loads.
- Exercise the generated loader in Node and standalone Wasm with nested
  arrays, unusual keys, malformed JSON, identity and changed globals.
  Compare the real tr46 table with Node and replay the dispatcher using
  the isolated diagnostic setup. Do not change published suite results.

## Result

The loader splits arrays longer than 256 elements into groups before the
compiler sees them. The destination has own array elements, so user
setters on the prototype cannot intercept the copy. A computed key keeps
`__proto__` as data. The old lazy cache and deferred error path remain.

The Node and import-free standalone probes matched the original tr46
table on all 9,262 rows and 8,408 UTF-16 mapping code units. The largest
function in the isolated probe had 148,549 Wasm bytes and one local.
Liftoff emitted 600,632 bytes for it.

In the isolated jsdom dispatcher diagnostic, the largest JSON initializer
dropped from 1,794,995 to 296,907 Wasm bytes and from 9,266 locals to two.
ARM64 Liftoff produced 1,508,476 bytes for it, down from 98,456,872. The
complete module grew by 273,557 bytes to 34,283,080. With the private
filesystem and UTF-16BE changes, the build compiled in 372.580 s, validated
and instantiated. Initialization progressed to a missing `node:net` import.
Node passed all seven tests and Wasm executed zero callbacks.

## Regression tests

`tests/issue-8815-cjs-loader-graph.test.ts` checks the row bound and
the effect of modified builtins. The same file compares a 513-row JSON
module in Node, the generated loader graph and standalone Wasm, including
the cached identity, numeric edge cases and an own `__proto__` key.
