---
id: 10570
title: Share private call environments that have the same retaining closures
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
goal: npm-library-support
related: [10433, 10540, 10554]
---

## Problem

The TypeScript 5.9.3 npm workload builds a fresh checker per short transpilation.
In a Linear Memory measurement on af2109305505 with 10548, 10549, 10554 and
10556, the checker created 1,454 closure records holding 72,764 payload bytes.
Only 71 corresponding function bodies had a separate entry in the diagnostic
run. These counts guide measurement only. A function can still escape or be
observed without being called.

## Implementation Plan

- Replay the recorded checker IR against current main. Count call-only
  declarations and fields after grouping. Test whether distinct closures with
  the same retaining sites can share one environment without extending the
  lifetime of a sibling's captured state.
- Extend the existing use proof in `src/ir/passes/closure-uses.ts` through
  every level of captures. Keep the existing signature, escape and mutation
  checks. Use the proof in `src/ir/passes/direct-environments.ts` with
  bounded layouts. Keep direct call targets separate.
- Keep group selection and its shared field budget in
  `src/ir/passes/environment-groups.ts`. Compute allocation order in
  `src/ir/passes/environment-order.ts`. Keep one rewrite for grouped and
  individual closures. Use the existing component finder for both graphs.
- Compare generated code and execution against main for the original
  checker snapshot and focused programs. Check both memory models, closure
  identity, mutable variables, nested callbacks, reentry and independent
  lifetimes. Measure native throughput and bytes separately. Keep the change
  only where a structural saving is demonstrated without incorrect results.

## Implementation

`ClosureUses` records who captures each cell during the existing traversal of
all reads. A private function cannot outlive the functions retaining it.
Collapse cycles of private holders first. Give each potentially escaping
holder one bit. Union the masks along the retention graph so overlapping
paths to the same holder count only once. If more than 1,024 bits would
be necessary, the affected functions get an unknown mask and cannot use
this extra grouping rule. There is no assumption about call frequency.

Both grouping rules require a common signature and share a 128-field
budget. The pass first matches existing groups. Only unmatched singleton
declarations with captures are candidates for the new rule. It plans
all scopes before rewriting their layouts. Each activation gets its own
environment, and dead allocations retire through the existing dead-code
pass. Unknown uses, writes and exposed identities still prevent sharing.
The JS environment does not enter this pass.

Even without a matching signature, a function used exclusively as the
implicit receiver of direct calls needs no JS metadata initializer.
Require an unused initializer result. Reuse the same proof and omission
set during the existing traversal, including for the members of groups.
The pass still considers owners with at least two declarations.

## Historical checker replay, 30 December

The first revision below is the control for this measurement. The next
revision combined exact masks with removal of unobservable initializers.
The final patch also forwards typed references and orders allocations.
The historical figures predate that combination.

All 3,483 recorded checker functions passed IR verification. A separate
comparison of the experiment and the refactored pass found zero structural
differences across those functions.

| Static checker entry | First revision | Follow-up |
| --- | ---: | ---: |
| Closure creations | 1,163 | 1,059 |
| Reference cells | 1,345 | 1,241 |
| Capture fields | 11,790 | 11,608 |
| Entry instructions | 15,796 | 11,852 |
| Call sites | 1,505 | 1,016 |
| String constants | 2,322 | 1,344 |

Three small factory programs passed in both versions. WasmGC size
decreased by 382 bytes for two private helpers and 182 bytes when one
sibling was public. With both helpers public it stayed at 61,158 bytes.
All 31 focused tests and the project typecheck pass on the follow-up.
On test262 3bdf15a6e251, all 134 previously selected cases passed on
each Wasm representation in the experimental build. Thirteen additional
cases per target on function names, lengths, arguments and source text
passed both the baseline and the refactored implementation. These are
targeted controls. The package measurements below apply to the first
revision only.

## Measurements on 30 December, first revision

Replay of 3,483 recorded TypeScript 5.9.3 checker functions at the pass
boundary. The original recording predates these patches. The comparison
uses the pass from main at `73d394702938` (the same two files as
`fa9c525130a8`) and that pass with this change. The IR verifier accepted
all 3,483 functions after rewriting.

| Static checker entry | Main | First revision |
| --- | ---: | ---: |
| Closure creations | 1,454 | 1,163 |
| Reference cells | 1,636 | 1,345 |
| Capture fields | 12,328 | 11,790 |
| Entry instructions | 19,925 | 15,796 |

The controlled stress program has 48 private leaves, each updating a
different binding, 48 private callers and a returned arrow selecting the
caller by index. The earlier rule keeps unrelated captures separate. This
change produces two groups of 48. A control returning a named function
instead passed its cells to a specialized body. The use proof stopped at
that call. Both control modules stayed byte-identical to main.

| Stress program, bytes | Main | This change |
| --- | ---: | ---: |
| Linear Wasm | 108,360 | 85,968 |
| WasmGC | 72,477 | 63,894 |
| Native arm64 | 227,840 | 174,256 |

Each backend matched JavaScript on 12 argument pairs. Both Wasm modules
have zero imports and retain the same four runtime diagnostics for
coercing functions to primitives. The inputs exercise numeric arithmetic.
Native ran in fresh processes with five seeds in balanced order and the
reverse order for each seed. The short run (960 factories per batch,
18 warmups, 23 samples) measured a paired median speedup of 5.13x over
main. The longer run (3,840, 60, 67) measured 7.60x. Both won all ten
pairs. The machine was busy and individual times varied considerably.
This measures construction and use of the small factory only. A complete
TypeScript benchmark has a different mix of work.

Two experiments after the first revision tested exact masks and
forwarding. Exact unions of bounded bit masks reduced the replay to
1,059 closure creations. Replacing a cell by its value at a proven later
capture reduced the 1,345 remaining cells to 1,195. Combining both left
1,122 cells. Forwarding alone won 7 of 10 pairs against the first revision
in each small run, with overlapping times. The final patch includes both
ideas. These figures describe intermediate revisions.

## Short TypeScript transpilation, first revision

The two builds used the same 28-file graph on `af2109305505` with the four
local changes listed above. Of 3,796 files under src and scripts,
only the two passes in that revision differed. The workload calls
`transpileModule` on a short declaration with a varying comment.

| Per invocation of createTypeChecker | Before | With shared environments |
| --- | ---: | ---: |
| Closure records | 1,454 | 1,163 |
| Single 64-bit field records | 1,635 | 1,344 |
| All counted records | 3,329 | 2,747 |
| Requested payload in bytes | 96,664 | 87,528 |

The original diagnostic counted 1,381 single closure constructors.
Another 73 calls each initialized a closure together with a cell. In the
patched build those counts were 1,116 and 47. Validate both targets of
each pair, the table entry and each site's execution count. Each of the
52 cases per module checked the result length and counted initializations
for 0, 1, 11 or 110 calls. Payload excludes headers and alignment.

The unoptimized Linear module shrank from 132,282,381 to 128,961,058
bytes. The compiler worker used 2,295 and 2,606 seconds of wall time,
2,556 and 2,901 CPU seconds, and a peak RSS of 9,586 and 9,398 MiB.
Compilation took longer in this single comparison under varying load.
Both modules still have 29,215 unsupported sites outside the exercised
paths. Neither the record counts nor code size predict runtime.

On Apple M4 with LLVM 22.1.8, a trace selected 7,526 functions for O3.
All functions remained in the native build. A separate seed trained the
profile. The local harness used 60 warmup and 42 timed batches of 110
calls, with two opposite orders on each of six held-out comment streams.
Diagnostic builds matched all 1,573 reference texts in Wasm and native
code, including after profile training. The native file with a profile
shrank from 226,737,032 to 223,754,232 bytes.

| Warm time per call | Comparison build | Candidate with profile | Node 25.9.0 | Bun AOT 1.5 |
| --- | ---: | ---: | ---: | ---: |
| Same patch without training | 316.10 µs | 259.08 µs | 250.93 µs | 64.87 µs |
| Previous build with training | 212.57 µs | 198.67 µs | 239.17 µs | 54.07 µs |

Within the second run the candidate won 10 of 12 pairs against its
predecessor. Median paired throughput was 1.110×, with an exploratory
95% resampling interval of 1.000–1.142 over the six streams. For the
three recurring arms, averaging four observations per stream gives
1.066× Node (0.992–1.162) and 0.282× Bun (0.233–0.453). The Node lead
is uncertain. These results use a local split LLVM build and a short
transpilation workload. They do not measure project type checking.

Separate CPU sampling of the same trained program objects found the
return address of the call to createTypeChecker in 22.6% of 2,919 samples
before and 23.1% of 3,637 after. Its own code accounts for 3.6% and 2.9%.
Six property and proxy helpers still take 19.1% of the candidate's
exclusive samples, including 8.1% in the wide key reader. These shares
overlap the call tree. They do not isolate the effect of this patch.

## Checks on the first revision

Both new structural expectations fail on the main snapshot. The observed
counts of function references drop from five to three and from three to
two. Disjoint lifetimes still keep four references. All 27 focused tests
and the project typecheck passed with the patch. On the pinned Test262
checkout `3bdf15a6e251`, all 134 selected function declaration, expression
and scope cases passed on main and the patched snapshot in both Linear
Memory and WasmGC. The selection covers `S13.`, `S13_`, `scope-` and
`eval-var-scope-` in the two function directories. The full edition gate
belongs to CI.

## Keep function references through nested environments

The first rewrite forwarded the JS value from the cell store. On linear
memory a reference takes four bytes, but a tagged value needs eight plus
any alignment padding. Keep the result of the closure allocation instead.
A capture passes its exact type and identity to the next level. Only the
original read needs a JS value. Earlier captures, mutation and untracked
uses still keep the cell. No new runtime representation is required.

The new test exposes both functions and reads them again through a returned
callback. It checks identity, a shared mutable binding and separate factory
activations on both backends. On Linear the two captures must be adjacent
32-bit loads. The prior version used 64-bit loads at offsets 16 and 24.

When the owner itself reads a binding, its entry prefix has already
initialized every declaration. Use the same typed reference in that
read. Earlier captures still need their cell until the final store.
The owner proof uses the existing immutable-cell and prefix checks.

## Capture immutable functions across declaration order

`orderEnvironments` moves closure allocations within the declaration
prefix when all inputs are available before the earliest allocation it
can move. Dependencies come first. Cycles retain their original order.
The pass leaves metadata, binding stores and user operations in order,
apart from removing stores and initializers proven unnecessary.
Mutable bindings and back edges keep their cells. The tests check
reversed dependencies, recursion and replacement by a sibling.

## Verification of the final patch

On 30 December 2026, the final patch alone on `7c947d443a2e` passed
55 tests with Node 25.9.0, one Vitest worker and `IR_VERIFY_ALLOC=1`.
The original direct environments suite passed 16 tests, the captured
values suite passed 24, and the closure initialization suite passed 15.
Both Wasm representations matched the JavaScript controls. Structural
checks covered adjacent 32-bit Linear loads, reverse dependency order,
recursion back edges and the separation of disjoint escaping holders.
Prettier and Biome lint passed for the six changed TypeScript files.

This check did not rerun test262 or time the native build. The impact
of the final combination on full TypeScript type checking and emit,
build time, peak memory, module size and native runtime remains open.
