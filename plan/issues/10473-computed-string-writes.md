---
id: 10473
title: Use an existing string key directly in shared ordinary writes
status: done
completed: 2026-12-29
sprint: current
created: 2026-12-29
updated: 2026-12-29
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [8863, 9153, 9768, 10443]
---

## Problem

The [TypeScript trace](https://github.com/loopdive/js2/pull/8775#issuecomment-8180687933)
on fe7b22 counted 80 writes per dynamic transpile in the source-file copy
loop. Each went through 25 helper calls before probing for existing data,
then searched the receiver again in Set. All 80 keys were strings and all
80 properties were new. This is a reason to test a shorter dispatch. It
does not measure savings.

## Implementation Plan

- Move the shared receiver and operand rules into
  `src/ir/program/dynamic-shared-member-access.ts` alongside the signatures.
- In `dynamic-member-access.ts` guard the shared strict and sloppy writers on
  a string already in hand and an ordinary carrier. Reuse the proxy-aware
  test from `dynamic-shared-named-access.ts`. Restrict facts to that branch.
- Use the existing unheld-key check and ordinary Set for that combination.
  Preserve typed array conversions, receiver identity and strict failures.
  Let all uncertain values use the original dispatch without replaying the
  right hand side. Leave guarded keys and writes with a separate receiver alone.

## Acceptance

- Compare execution against Node for fresh and existing keys, descriptors,
  mutations during evaluation, proxies, receivers and conversions. Exercise
  both standalone targets and check the emitted shared writer.
- Count the writes on a freshly compiled TypeScript 5.9.3 workload. Check
  complete output separately from timing. Compare full dynamic transpiles
  with the same main revision, Node and Bun AOT. Report size and warm and
  cold performance separately.

## Implementation and controls

The strict and sloppy writers first take the existing numeric element route
when it applies. The shared writer then asks the same proxy-aware carrier
question as named accesses. Only its positive arm can narrow the key. It
copies the SSA value on that arm, so facts about the general key and other
receivers do not escape the branch. Both arms still use the same property
operation. The helper signatures and operand rules now live together.

On the first attempt an availability check for named read helpers prevented
this code from running at all in generated shared writers. A test of the
emitted Wasm caught identical output. A second attempt bypassed the probe
for a writable existing entry. This made overwrites 27% slower in the first
control, so the final version retains the probe and the numeric route.

Local controls on c932fb53 used Node 25.9.0, six fresh processes and
41 paired groups each. A call wrote 40 keys on each of 100 iterations.
The groups rotated two instances of each build. Median paired changes in
time were −19.1% for overwriting named fields and −5.4% for adding fields.
For the latter, two copies of the same version differed by 9.2% in the
median absolute comparison, so the magnitude is uncertain. Array indices
(−1.5%) and numeric object keys (+1.0%) were within the control spread.
These are small, unoptimized standalone controls, separate from the
package measurement.

### Correctness

- 212 tests passed in eight focused suites on the revised patch, including
  five new checks. The structural check covers both shared writers. Runtime
  checks include changes during evaluation of the right-hand side, coercion,
  inherited setters, typed elements, proxy receivers and non-extensible objects.
- At test262 revision 3bdf15a6, all 94 selected assignment, Reflect.set
  and Proxy.set files passed on WasmGC and on linear memory before and after.
  The honest runner verified 85 IR executions and nine parse negatives on
  each backend. No file changed verdict or strictness. This is a subset.
- In 46 further cases, 44 passed. Two assertions also fail on untouched
  c932fb53 with the same messages. The computed deletion of
  `Array.prototype.map` in issue 7692 did not trap. In issue 9768 the
  strict `set({}, 1)` caller did not emit the expected named helper.
  The tests are unchanged. See `final58.json`, `extra58.json` and the
  two filtered controls in `ref58/.tmp/check/{unchanged58,strict58}.json`.
- After updating the branch to 1a2fab92, 59 checks passed across this change,
  for-in reads, own-property queries and enumerable counts (`newest58.json`).
  The source patch matched the one used for the measurements below.

### TypeScript 5.9.3

Local artifacts under `.tmp/check` on 2026-12-29. Both isolated builds
started at c932fb53. Only the three IR files differed. The workload is the
npm-compat dynamic `transpileModule` of `const answer: number = 42;` with
a varying runtime comment, ESNext modules. It measures a small transpile,
not project checking. Both Prepared IR modules had zero imports.

- In `{base58,changed58}-texts.log`, all 143 full outputs of each instrumented
  raw module agreed with Node. The output digest starts with `65c18d719b52`.
  Timing used separate uninstrumented binaries with output-length checksums.
- In `{base58,changed58}-trace.log`, each transpile reached `__member_set_throw`
  161 times (59 numeric, 102 string). Direct calls issued inside that helper
  fell from 3,945 to 1,878 per transpile, averaged over 700 calls. That count
  excludes its callees' work.
- In `{ref58,cand58}/.tmp/check/clean.json`, Prepared IR compilation took
  1,103.36 and 1,668.34 s, optimization took 62.99 and 47.36 s. One build
  each under different machine loads cannot establish a compile-time trend.
  Raw size went from 64,837,617 to 64,838,249 bytes. O1 went from
  54,313,962 to 54,314,446 bytes (+484). O1 SHA-256 prefixes are
  `41c477c7ab3a` and `28fe236bd1d9`.

In `paired58.json`, each configuration ran in seven cold and seven warm
processes in rotated order on the same host. Cold timings in ms are medians
by phase. Instantiation includes Wasm startup. JS load covers loading the
driver and TypeScript. The residual includes process startup and harness.
Phase medians need not sum to the median total. Warm times are medians of
each process's mean in µs per transpile, including all 60 batches of 100
after 80 warm-up batches of 100.

| Variant | Read | Wasm compile | Instantiate + start | JS load | First call | Residual | Cold total (ms) | Warm (µs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| c932fb53 O1 | 4.87 | 45.48 | 56.03 | — | 121.56 | 34.39 | 261.34 | 321.70 |
| Candidate O1 | 4.75 | 45.17 | 55.51 | — | 121.27 | 35.55 | 261.82 | 295.45 |
| c932fb53 raw | 5.65 | 46.35 | 53.26 | — | 137.02 | 34.91 | 277.37 | 271.96 |
| Candidate raw | 5.76 | 47.20 | 56.14 | — | 139.39 | 34.22 | 279.31 | 336.28 |
| Node 25.9.0 | — | — | — | 98.38 | 13.27 | 24.09 | 135.30 | 162.55 |
| Bun 1.5.0 | — | — | — | 147.15 | 15.38 | 10.64 | 175.96 | 97.62 |
| Bun 1.5.0 AOT | — | — | — | 3.72 | 0.93 | 8.61 | 13.27 | 39.90 |

Compare within each rotation before taking medians. O1 achieved 0.52×
the speed of Node and 0.15× that of Bun AOT. The two O1 rows cannot
establish an improvement over c932fb53. The candidate won three of seven
pairs. The paired median time rose 3.12% with changes ranging from −44.88%
to +44.00%. Machine load varied from 6.37 to 14.30. The distribution
of individual means is why the two unpaired medians suggest the opposite.

In a second control (`same-{58,59,60,61}.json`), each of four fresh Node
processes loaded both hash-checked O1 modules in alternating order. After
120 warm-up batches, each pair of 100-transpile batches reversed its order
from the previous pair for 160 pairs. Mean times changed by −3.20%, −1.87%,
−1.72% and −2.92% across the four processes. Grouping eight pairs at a
time, the candidate took less time in 52 of 80 blocks with a median change
of −1.09%. The four processes are the independent repetitions. This is a
small effect in the alternating control. There is no evidence for a large
end-to-end gain from the reduced call count.
