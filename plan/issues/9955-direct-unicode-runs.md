---
id: 9955
title: "Compile delimited Unicode character runs to a direct matcher"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
goal: npm-library-support
related: [8988, 9140, 9152]
---

## Problem

The IR path interprets every RegExp that contains a Unicode code point class.
A capture in a pair of delimiters often accepts every surrogate and every supplementary
code point. ESLint 10.0.3 uses one of these patterns for diagnostic substitutions. On
`5d49e835`, a CPU profile of its real `lib/linter/interpolate.js` compiled to standalone
WasmGC at O4 showed `__regex_run` as the largest single cost (1,315 exclusive samples).

## Implementation Plan

- Prove in `delimitedPointRuns` in `src/runtime/wasmgc/values/regexp-direct/program-flow.ts` when the direct matcher's ordinary greedy loop
  over UTF-16 units can implement a code point loop. Keep the original program for
  interpreter use, including linear fallback. Reuse the existing class membership and
  loop emitters. Do not select by pattern text or application.
- Require an unambiguous entry and a disjoint exit. The loop must not distinguish either
  half of a surrogate pair from the complete point. No captures or assertions may intervene
  between adjacent repetitions. Keep other shapes in the VM.
- Compare the actual Wasm matcher, the interpreter and Node on whole strings and subranges.
  Check captures, malformed UTF-16, missing delimiters, quantifiers and rejected shapes.
  Measure the same end-to-end ESLint substitutions in both builds and native JavaScript.

## Acceptance

- Eligible loops lower directly. A pattern that could observe a position inside a pair
  remains interpreted. No template or test-source rewriting.
- Compare bytes, compile, module compilation, startup and warm time independently.

## Results on 2026-12-27

Node 25.9.0, standalone O4, base `5d49e835797fd`. The real ESLint 10.0.3
`lib/linter/interpolate.js` substituted `{{ rule }} expected at line {{line}}. {{unknown}}`
with rule `semi` and line `String(i)` for i from 0 to 1,999. Each invocation checked every
output against the expected string, including the unknown placeholder, and summed the
lengths to 76,890. All lanes agreed.

| Engine | Compiler ms | Wasm compilation ms | Init ms | Harness setup ms | First call ms | Warm median ms | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Native JS on V8 | — | — | — | — | — | 1.876 | — |
| Legacy direct | 4,478 | 4.81 | 1.00 | 1.90 | 83.83 | 20.154 | 315,746 |
| IR before | 9,361 | 0.91 | 2.68 | 0.74 | 51.00 | 7.806 | 208,894 |
| IR after | 7,393 | 4.94 | 0.93 | 0.16 | 23.01 | 6.047 | 209,790 |

The single startup observations include scheduling noise. The base compile time comes
from the earlier build of the identical module. The warm comparison used both IR modules,
the legacy module and V8 in one process. It exhausted all 24 orders once for warmup and
twice for measurement, five calls per lane per group. The new IR won 38 of 48 groups
against the base. Its wall median fell 22.5%, for 896 extra bytes. The median of paired
thread CPU savings was 23.1%. The ratio of wall medians gives 0.31× V8. The local
measurements are in `.tmp/complete.json`. The IR module hashes begin `5ca75ddab005` and
`732132dc512f` respectively.

- 56 focused tests passed across #8988, #9140, #9152 and #9955.
- 99 original ESLint linter cases passed on Node and on both IR revisions using the
  same local test adapter for imports, registration, assertions and spies. Sources came
  from the pinned revision `bfce7eaa0ec5`. The files cover interpolation (18), rule
  fixes (18), virtual files (5) and source fixes (58). The full `Linter.verify` workload
  was outside this measurement.
