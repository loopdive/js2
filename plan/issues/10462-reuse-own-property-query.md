---
id: 10462
title: Reuse the own-property guard's answer for computed keys
status: done
sprint: current
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
assignee: ttraenkler/codex
priority: high
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [7710, 8547, 10031]
---

## Problem

On main `fe7b22281bd4` (2026-12-29), the borrowed `hasOwnProperty`
and `Object.hasOwn` methods each contain two calls to `js.object.has-own`
in a program that lists own keys. The two sites belong to separate arms
for functions and objects. Within each arm the optimizer already reuses
the guard's answer. Even on a hit the code tests the owner and key of
every potentially missing well-known symbol.

## Implementation Plan

1. Inspect both presence queries with and without a program that calls
   `Reflect.ownKeys`. Count call sites separately from calls per execution.
2. Compare a shared receiver arm and an early return on a successful
   presence check, independently and together. Run pure-hit, pure-miss
   and enumerability controls.
3. Preserve key conversion, the function prototype guard and the
   fallback that checks omitted symbols. Keep the distinct enumerability
   selector and the guards for descriptors and writes.
4. Compare with Node for both standalone targets after mutations, proxy
   traps, symbol keys and namespace binding errors. Inspect the emitted
   Wasm for ordinary objects and functions.

## Result

In `src/ir/program/own-property-guards.ts`, `ownPropertyOfKind` provides
a way to box an existing presence result to `unlessStored`. On a hit,
the borrowed `hasOwnProperty` and `Object.hasOwn` methods can now answer
immediately. A miss still checks the possible missing well-known symbols
before returning false. The result is local to one query after key
conversion. A later query observes any intervening changes.

The function and object arms remain separate. Both now skip three symbol
comparisons on a hit in the measured program. Each arm has one presence
call. The old optimizer also reused that call, so the win comes from
skipping checks. `propertyIsEnumerable` still uses both selectors.
The existing Boolean instruction builder replaces two hand-built
instructions in the guard code.

### Isolated measurement on 2026-12-29

On `fe7b22281bd4`, each invocation of the test used a repeating
sequence of four own keys and one absent key. It ran the two methods
50,000 times each and finished with an enumerability check. Every run
returned 80,001. After 24 warmups the Node 25.9.0 process rotated the
four WasmGC builds and the native JS version for 80 groups. Wasm
optimization was disabled to isolate the IR change. A separate process
ran a compiled Bun 1.5.0 executable. Medians exclude compilation and
startup.

| Variant | Warm ms | Wasm bytes |
| --- | ---: | ---: |
| Main | 2.491 | 122,921 |
| Shared receiver arm only | 2.652 | 121,605 |
| Early return only, retained | 1.880 | 122,921 |
| Both | 1.878 | 121,601 |
| Node | 0.518 | — |
| Bun executable | 0.252 | — |

The early return alone took 23.9% less time in the median paired
comparison and won 73 of 80 groups. Combining it with a shared
receiver arm slowed the no-list, all-miss and enumerability controls
by 8.2% to 15.6%. This is why the patch keeps the original dispatch.
The measurements describe the loop only. Full TypeScript transpilation
is a separate benchmark.

### Controls after synchronizing with main

On `25f70e645257`, both the baseline and the retained change reproduced
their earlier binaries for all five inputs. Ten fresh Node processes
alternated instantiation order and rotated the inputs, with 24 warmups
and 48 measured pairs per process. Comparing the medians of the paired
time changes across processes gave the following results.

| Input | Change | Processes faster out of 10 |
| --- | ---: | ---: |
| Four hits, one miss | −23.42% | 10 |
| Hits only | −29.17% | 10 |
| Misses only | 0.00% | 5 |
| Fixed keys without own-key listing | −0.05% | 5 |
| Enumerability with unused presence methods | +1.18% | 3 |
| Enumerability alone | +0.91% | 2 |

The fixed-key and pure enumerability controls had byte-identical
modules before and after the change. In the enumerability program
that also loaded the two presence methods, only those two uncalled
methods changed in the emitted Wasm. I cannot resolve a speed
difference in the controls from these timings.

### Correctness

All 21 tests in five suites passed with allocation verification on
`25f70e645257`. They cover borrowed methods, own keys, the two presence
queries and proxy behavior. The new tests check both standalone backends
against Node for converted keys and mutation. They also check the emitted
call order and an uninitialized namespace export.
