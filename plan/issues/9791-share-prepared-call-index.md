---
id: 9791
title: "Share call discovery across Prepared IR analyses before Wasm emission"
status: in-review
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: refactor
area: ir
goal: performance
related: [7682, 9784]
---

## Implementation Plan

Share one call index for the current function bodies between prepared-call-plan.ts
and inline-small.ts. Keep direct recursion and fan-out separate from speculative
method edges. Inspect monomorphize.ts for another redundant call scan. Reuse
the existing iterative strongComponents algorithm. After rewrites, rebuild
facts from current functions. Keep the unprofiled path light. Check nested
calls, recursion, changed bodies, string provenance and guarded calls, then
compare the emitted Acorn module with the same revision before the change.
Measure compilation and parser execution separately.

## Results

The shared function index now retains block sizes and editable root
positions separately from nested ordinals and async states. The inliner
and monomorphizer use directCallGraph in known-callers.ts. Each rebuild
binds the current units and computes cycles using the iterative
strongComponents algorithm. The profiled plan reuses indexed callables
and the same algorithm with its additional guarded edges. The graph
does not transfer guarded facts to dispatchers or keep stale summaries
across a rewrite. A new backedge inside a conditional used to evade the
monomorphizer's top-level search. A test with two equal-cost bodies
fails on the parent and passes here, including the acyclic control.

On the regular Prepared standalone build of Acorn 8.16.0 a separate
counter build reproduced the same raw module. Before, the inliner used
one SCC walk and monomorphization started 487 reachability searches.
Now each stage runs one SCC walk. Of 487 index requests at each stage,
322 then 5 required a fresh body scan. Monomorphization checked clone
eligibility 25 times instead of 231 and required no local argument-type
maps instead of 487. Those counts concern this pass alone. No full
profile plan runs without training.

The raw module (1,710,941 bytes), regular O3 (1,517,334 bytes) and
externally profiled O3 (1,691,879 bytes) match the respective controls
byte for byte. Six alternating groups, 70 warmups and 26 paired blocks
per group on ARM64 Node 26.15.1, used the unchanged source at runtime.
Median elapsed / thread CPU in ms for the full warm self-parse

| Build | Elapsed | Thread CPU | Paired time vs V8 |
| --- | ---: | ---: | ---: |
| Stock V8 | 3.294 | 3.298 | 1.000 |
| Prior regular O3 | 7.347 | 7.337 | 2.217 |
| Regular O3 | 7.335 | 7.319 | 2.229 |
| Existing external profile | 6.045 | 6.045 | 1.842 |

The paired candidate/control ratio ranged from 0.968 to 1.040 with
identical code. No parser speedup is attributed to the index. The
existing profile, trained only on esbuild and Axios, is separate.
The corpus matched 23 ASTs, 41,890 tokens including EOF and two API
cases before O3 and with either O3 policy. Another driver matched all
522 mutations before and after regular O3.

Typecheck and 177 tests across 13 focused suites passed. Two additional
suites had four failures also reproduced against the unchanged parent.
Three allocation-provenance assertions in issue-4113 and one async
value-numbering assertion in issue-3518 remain open. No tests were relaxed.

Two compilations in each of four processes, ordered candidate, parent,
parent, candidate, gave median elapsed / thread CPU of 9.992 / 9.823 s
on the parent and 9.752 / 9.651 s here. Elapsed times ranged from 9.47
to 10.74 s and 9.52 to 10.86 s respectively. Background work varied.
This small sample does not establish a compile-time speedup.
