---
id: 10095
title: "Prove literal CommonJS loads through guarded module aliases"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [8815, 9094]
---

## Problem

The standard Lodash CommonJS dynamic benchmark at 46a8989c61 stopped
after 59 seconds at one abort body for an unknown require argument.
A diagnostic copy with the linked name supplied by hand completed the
unchanged operation with checksum 54 on both sides. The production linker
must establish the set from source and remain conservative when it cannot.

## Implementation Plan

1. In `src/cjs-wrapper-names.ts` and `src/ir/analysis/cjs-closed-module-alias.ts`,
   distinguish guarded local aliases of the wrapper module whose uses
   cannot pass its require to another caller. Admit only complete proofs.
   Reject escapes, unknown properties or argument names and rebinding.
2. In `src/cjs-module-loader.ts`, retain the module object and method
   lookup as written. In `src/resolve/cjs-loader-graph.ts`, require an
   isolated, eagerly evaluated module before accepting a probe of a
   potentially inherited property. Check the prefix for side effects. With a closed proof only, omit the computed-name
   abort and keep normal failure for missing literal modules.
3. Exercise positive and negative proofs in
   `tests/issue-10095-cjs-module-alias.test.ts`, run the existing
   CommonJS loader suite and typecheck. Compile the same pinned Lodash
   entry with unmodified benchmark inputs. Accept only verified checksums
   and keep test and performance outcomes separate.

4. Verify the existing Lodash alias controls in
   `tests/issue-6751-cjs-aliased-module-exports.test.ts` through the public
   wrapper for standalone exports. Two controls on unmodified compiler
   ef1956a9 failed before invoking the test functions because the test
   looked up JavaScript names directly on the raw instance. Retain all
   expected values and the zero-import check.

## Verification

With the changes on ef1956a9, the regular Prepared IR workers compiled
the unchanged Lodash 4.18.1 CommonJS entry. The sums of the lengths from
words and kebabCase matched Node 25.9.0. Nine paired rounds for each
input, O4 without flatten, concurrent machine load.

| Input | Checksum | Build (s) | Wasm bytes | Wasm (µs) | Node (µs) | Paired speed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Dynamic | 54 | 75.31 | 3548387 | 14.088 | 0.704 | 0.0504× |
| Static | 26 | 74.25 | 3547769 | 3.237 | 0.336 | 0.1028× |

All 107 tests across four CommonJS suites and type checking passed.
The negative controls cover an alias passed out of the module, unknown
arguments, writes, eval, shadowing, and an inherited getter installed
before the guarded read. No changes to the benchmark or generated data.
