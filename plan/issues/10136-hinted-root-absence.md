---
id: 10136
title: Avoid a second property walk after proving a miss at Object.prototype
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: npm-library-support
related: [7725, 7756]
---

## Reproduction

On 355fd64f3f the dynamic Axios isAxiosError workload takes 51.85 ns per
operation in standalone O4 versus 3.04 ns in Node 25.9.0. A separate raw Wasm
profile attributes 374 of 1,823 samples to builtin lookup. The hint has
already visited both live property tables when the marker is absent.

## Implementation Plan

Extend buildHintedDataGet in src/runtime/wasmgc/values/hinted-data-get.ts
to reuse the bounded hash proof on the realm's Object.prototype. Require
the real singleton and its current null parent. Retain the kernel walk
for shadowing, partial identities, exotic carriers and uncertain probes.
In src/runtime/wasmgc/values/builtin-function-prototype-bodies.ts use a
single status emitter for hits and ROOT_MISS in both result modes.

Compare the executable module with fresh Node realms for collisions, new
descriptors, inherited getters, undefined shadows, deletion and a longer
prototype chain in tests/issue-10136-hinted-root-absence.test.ts. Run the
existing hinted-read controls and both original Axios lanes. Require equal
results, preserved status codes, a measurable speedup and no new hash or
lookup algorithm. Report binary size independently.

## Verification

The original receiver and root tables use the same bounded proof. The
root keeps its distinct ROOT_MISS status. An independent review found a
duplicate conversion from externref on the already internal base in the
first prototype. A quick-build counterexample failed module validation.
The final change compares the internal base directly and converts only
the external singleton. The quick-build test now validates, instantiates
and returns both the expected hit and the expected miss.

On c6ae3daf, 39 checks across four suites passed and both cases in the
new file passed again after switching the import control to quick-build.
The original Axios 1.16.1 helper and an independent alternating-marker
control matched Node on each of 40 combinations of seed and batch length
for both raw and O4 builds. The catalog query correctly returns zero and
the alternate program exercises nonzero counts. No expected result was
substituted into the generator.

The unchanged compiler control from c6ae3daf and the candidate were
compared with the same Axios operation. All 18 paired batches of one
million calls per mode improved. Median paired changes were -22.29%
dynamic (51.09 to 39.77 ns) and -28.25% static (39.00 to 27.68 ns).
The O4 modules grew by 378 bytes each. The ordinary nine-round candidate
workers reported 0.075x and 0.066x Node respectively. Results are local
and subject to concurrent load. No score or package source was edited.
