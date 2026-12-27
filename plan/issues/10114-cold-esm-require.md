---
id: 10114
title: "Preserve free require calls in ES modules during cold benchmarks"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
sprint: current
related: [9435, 10105]
---

## Problem

The cold JavaScript bundle for styled-components 6.4.4 fails before
execution. esbuild asks for `stream` when it sees `require("stream")`
inside a method of the ES module. The package graph contains no such
import. In Node ESM this is an ordinary lookup of the name `require`
when the method runs.

## Implementation Plan

- Keep the regular in-memory bundle and the same entry, inputs, clock,
  result checks and number of cold processes. Reuse its resolver for
  programs with free calls to Node built-ins in JavaScript ES modules.
- Require esbuild's free-call classification and ES module format. A
  declared resolution, a true import or a missing package or local
  dependency must still be resolved within the program.
- Preserve the free name in a classic script. The default IIFE format
  supplies a synthetic function for external calls, which changes
  `typeof require` and the error on invocation. Use esbuild's CommonJS
  output mode for these programs with a virtual ES import of the entry.
  No CommonJS globals or host modules enter the benchmark.
- Verify the original output bytes for unaffected programs. Test
  shadowing, time of lookup, errors, side effects and missing graph edges
  in `tests/issue-10114-cold-esm-require.test.ts`.

## Verification

18 tests passed across the new regression file and the existing cold and
dashboard suite. Six unaffected programs produced byte-identical scripts,
including TypeScript, JSON, CommonJS, a mapped dependency and local
shadowing. The two positive free-call cases on the original code failed
while bundling.

The two official npm workers ran serially on 2026-12-27 with Node 25.9.0,
1,500 MiB of old space and one Binaryen core. The local copy combined
bb94d9d0, the compiler change from 345fa66d09 and this bundler change.
Each side ran in nine fresh processes for the cold result. Each warm
result used two warmups and nine paired rounds. All checksums agreed.

| styled-components 6.4.4 | First result | Cold Wasm | Cold JS | Warm paired speed vs Node |
| --- | ---: | ---: | ---: | ---: |
| Runtime input | 41 | 532.625 µs | 4,530.292 µs | 0.195× |
| Static input | 12 | 167.917 µs | 4,347.833 µs | 1.897× |

The performance table rendered the runtime-input row as 8.51× cold and
0.20× warm. This table divides the timing medians. Static input is excluded.
The operation tests the type of the imported `css` function and adds the
input length. Static optimization reduced its Wasm artifact to 201 bytes.

The extra check for conditional calls was added after the timed runs.
The final dynamic and static scripts were byte-identical to those timed.
A separate call of `interleaveWithNodeStream` on the same package graph
sealed the sheet before raising `ReferenceError: require is not defined`.
The original bundler had refused all three graphs.

## Boundaries

Only an unresolved Node built-in requested by a free `require` in a
JavaScript ES module (.js or .mjs) qualifies. The measured program gets
no Node loader. Missing imports, broken mappings, ordinary CommonJS
dependencies and unknown packages stay errors. A qualifying module that
also contains a conditional `require` argument is conservatively refused.
esbuild can move its condition ahead of the lookup, making side effects
observable even when the lookup must throw.
