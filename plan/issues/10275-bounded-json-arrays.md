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
- Review on cf84aa5324ac8c found 65,536 values in one generated function
  for both a 257 by 256 and a 256 by 256 array. Charge nested entries to
  the same 256-entry budget, including object properties. Bound the work
  to assemble the parts too. Reuse the JSON key and number spelling from
  `src/shared/contracts/typed-module.ts` without adding dependencies to
  the Test262 loader. Verify the generated source and compare the isolated
  tr46 table in standalone Wasm before and after the change.

## First implementation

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

## Nested values and assembly

The revised generator visits containers from their children up. Each
function holds at most 256 data entries across all nested arrays and
objects, or combines up to 256 groups. Object spread copies own data
properties in order. Array elements are written only after reserving
own slots. One function per distinct length returns a fresh dense array
of up to 16,384 constant nulls. These need no live row temporaries.
For longer arrays, a derived class defines own slots on the array returned
by its base constructor. This avoids intercepted writes when the program
changes globals or prototype properties.

On Node 25.9.0, comparing cf84aa5324ac8c with the review changes on
2026-12-28, the peak payload dropped from 65,536 to 256 values for both
matrix sizes above. The 257 by 256 case grew from 528,558 to 542,524
bytes of generated source with the string `"value"` in every cell.
The loader still returned all 65,792 strings. A flat 65,537-element case
with the same string dropped from 873,576 to 546,067 source bytes at
that stage. Keeping its dense prefix in the next revision brings this
to 629,015 bytes.

An isolated `compilePreparedBenchmark` standalone build of the tr46
6.0.0 table matched all 9,262 rows and 8,408 UTF-16 mapping code units on
both versions. The module shrank from 1,167,865 to 1,164,027 bytes. The
largest body, reserving slots, went from 148,548 to 148,212 bytes. The
largest group of row values went from 25,413 to 5,724 bytes, and the
maximum number of locals per function fell from 258 to 74. Writing each
group to the destination directly avoids an intermediate array of groups.

For each already compiled module, the first load in a fresh instance took
a median 1.37 ms before and 1.26 ms after. A third build with a replaced
array iterator and inherited index setters took 1.36 ms and returned the
same results. We ran all six orders for six warm-up groups and 60 measured
groups on a shared machine. The paired median difference was −0.043 ms,
with quartiles −0.630 and +0.316 ms. No speedup is claimed.
The jsdom dispatcher figures above predate this revision.

## Review at the dense array limit

On 947b35f4d0c1, an array of 16,385 numbers dropped the entire dense
reservation and evaluated 513 classes to define its slots. Keep the
16,384-slot prefix and define just the suffix, using fixed field names
when the largest suffix fits in one block. Larger suffixes use blocks of
128 computed fields. The number of block classes falls to one for 16,385
elements and from 2,049 to 385 for 65,537. No extra payload is staged.
The loader source for 16,384 numbers, both matrices and the tr46, Ajv 6
and css-tree JSON samples stayed byte-identical to 947b35f4d0c1.

On Node 25.9.0, we measured only the first load from fresh instances of
the compiled loaders. We ran all six orders for six warm-up groups and
30 measured groups, checking every index and cached identity separately.
For 16,384 values the original median was 0.088 ms in JS and 0.936 ms in
import-free Wasm. For 16,385 values it went from 6.710 to 0.046 ms in JS
and from 6.612 to 0.449 ms in Wasm. The generated JS grew from 93,187 to
174,789 bytes and Wasm shrank from 447,228 to 408,321 bytes. The largest
Wasm body grew from 15,845 to 262,164 bytes, matching the existing bound
at 16,384. These are isolated loader results on a shared machine.

Separate import-free builds returned all 16,385 and 16,513 distinct
numbers in order, including index 16,384. The replaced iterator and both
inherited setters stayed unused while the array was built. Calling them
directly afterwards produced three hits.

Invalid JSON used to call the application's current `JSON.parse`.
Replacing it with `() => 123` made both `{` and a nonbreaking space
followed by ` 7` succeed in JS and Wasm. The loader now captures the
realm's SyntaxError constructor at initialization and throws a fresh
error with the original parse message on each load attempt. Both
probes produced two distinct SyntaxErrors for each input.

## Regression tests

`tests/issue-10275-json-initializer.test.ts` counts entries in the parsed
source and executes the loader with modified builtins. It also checks
deep nesting, discarded duplicate values, a byte order mark and delayed
syntax errors. `tests/issue-8815-cjs-loader-graph.test.ts` compares Node,
the generated loader graph and standalone Wasm on a 513-row table, a wide
object and a 16,385-element array. It checks cached identity, numeric edge
cases, key order, an own `__proto__`, an inherited setter and a replaced
array iterator.
