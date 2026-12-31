---
id: 10512
title: Keep proofs through known calls and confine uncertainty to reachable values
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-29
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: ir
goal: performance
related: [9115, 10198, 10511]
---

## Problem

The [ordinary CLI controls](https://github.com/loopdive/js2/pull/8775#issuecomment-8196555501)
show a loss of unrelated numeric arrays when one reaches its checker via
`.call`. The first flow identifies the built-in correctly. The later
analysis of array uses sees a built-in and rejects every array that
shares a downstream receiver with the argument. Publishing a function
can also open reads of unrelated global names.

## Implementation Plan

- In `src/ir/analysis/object-flow` let the array use check look through
  the original Function.prototype.call to a proven local target. Share
  the existing checks for known built-ins and functions of the program.
  Keep the receiver separate. Treat an unknown target or a possible
  accessor, spread, proxy, realm bridge or outside call conservatively.
  Do not remove any evaluation or change how a call runs.
- Trace a write to the global object through the existing flow of values
  handed to outside code. Separate publishing a value from a demonstrated
  ability to modify unrelated bindings. Preserve genuine re-entry and
  calls with unknown arguments. Avoid a second table of global names.
- Test the proof and both emitted memory models. Include adversarial cases
  for changed methods, aliases, side effects, receivers and parameters.
  Use the unmodified CLI cases to compare revision 4336d63c with this
  change. Recheck the relevant editions, Octane and Acorn before merge.
- Keep one decision for each proof and reuse the proven-call machinery.
  No checks by program name, no frozen methods and no instruction count
  or timing assertions in unit tests.

## Result

A call through Function.prototype.call now uses the existing single-callee
proof. A local array argument can keep its representation when the target
and all uses are known. The receiver remains separate. Closed scripts can
publish a function without treating every method of Object.prototype as
called. Actual reads still traverse the full chain.

Review caught a counterexample in the initial patch. JSON.stringify with
a replacer array reads inherited property names and can reach a nested
getter. The open receiver that handOutLoose already propagates now keeps
the full chain visible for these objects, including after publication.
On main `7c947d443` plus this change, the direct, nested and already
published cases each admit the string written by the getter in both
passes. The initial candidate incorrectly reported only int32 in all
six checks. Node and the compiled scripts observe the getter.

The two focused suites passed 28/28 on Node 25.9.0. TypeScript 7 and
Biome passed. The edited NavierStokes program still has six numeric
arrays. None of the ten selected DeltaBlue calls to Planner, Variable,
chainTest or deltaBlue has an open target. These are analysis checks.

## Historical measurements before the review correction

Compared with main `4336d63c7e` on 29 December 2026 using [the plain CLI pairs](https://github.com/loopdive/js2/pull/8775#issuecomment-8196555501).
[Six alternating groups per engine and target](https://github.com/loopdive/js2/pull/8775#issuecomment-8197096620) ran the same edited scripts through the standalone CLI with `--target wasi -O --beside-linear`. Medians in milliseconds exclude compilation and instantiation.

| Workload | Node 24 GC | Node 24 Linear | Node 22 GC | Node 22 Linear | Proofs |
| --- | --- | --- | --- | --- | --- |
| DeltaBlue | 3289 → 306 | 2120 → 300 | 4326 → 488 | 3434 → 535 | 46/640 → 278/584 |
| NavierStokes | 2202 → 338 | 1647 → 317 | 2915 → 390 | 3208 → 447 | 203/456 → 329/451 |

- The worst paired median edited/control ratio after the change was 1.072. All four unedited modules matched main byte for byte.
- DeltaBlue shrank from 642,564 to 129,204 bytes on GC and 838,181 to 198,994 on Linear. The combined build took 15.06 → 3.51 seconds in one run.
- NavierStokes restored six specialized numeric arrays. This costs 26,393 extra bytes on GC (150,333 total) and 30,060 on Linear (220,519 total), below the unedited sizes. Combined build 5.95 → 5.63 seconds in one run.
- All six Octane speed guard inputs and both Acorn modules were byte-identical to main. All 126 selected test262 cases passed on both backends on each revision, verified by file. This scoped check covers global code, the global object and calls. Full edition checks remain with the queue.
- 91 focused tests, TypeScript and lint passed. The former global object tests now share their script-flow helper. The array proof reuses the known-callee check, and only the synthetic traversal of exposed objects can exclude a prototype already accounted for at its stores.
