---
id: 10577
title: Prove stable Object.keys across computed reads
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Use the whole-program built-in flow in sealed-program.ts when computed reads
hide the set of writable names. Feed the proof into the existing realm
global survey and Object.keys call lowering. Keep the receiver, escape,
library, dynamic-code and write checks. The shared survey must not cache
a consumer-specific proof. Share the library check with the own-property
predicates. Keep one implementation of key enumeration for both backends.

Check the emitted IR, compare observable behavior with Node for accessors,
constructor aliases, deletes, computed writes, proxies and local bindings.
Measure native builds of fast-deep-equal and a direct enumeration loop
with runtime inputs against the parent, Node and compiled Bun.

## Implementation and review

The ordinary flow can suppress a constructor reached through an unknown
name. For programs that use both a computed read and Object.keys,
whole-program.ts also runs the existing bounded audit, which follows
inherited names. This costs up to one more flow analysis per uncached
candidate. Budget exhaustion, a possible change, passing a shared value
to unknown code or dynamic evaluation prevent the new fold. Libraries
and other realms keep the earlier restrictions. The audit uses
computedReadKey for both member access and patterns.

The realm survey records the set of reaching stores before computed
reads widen it. When a store names an Object static, no other static
call may assume the whole constructor stays frozen. The extracted
object-static-uses.ts survey shares the member write test with global
binding analysis. The runtime keeps indirect writers available when
the flow finds computed members of Object. A computed read elsewhere
does not by itself require retaining those methods.

The review rejected recognition of particular string fragments. The
tests now assemble names with a nonempty separator and parentheses,
extract descriptor writers and use computed destructuring keys.
A direct IR assertion calls the reader. Both backends use the existing
enumeration intrinsic. Four static replacement cases formerly expected
to abort now have to return the same value as Node. One separate case
with a closure still aborts. The older source survey test uses the same
global binding setup as the compiler.

## Validation

191 tests passed in eight files. The extra audit is bounded and runs
only for candidates. A single instrumented build found 268 ms of process
CPU in the checks for the enumeration case and 303 ms for the reused
pairs. These are isolated samples. Build time is excluded below.

Two series of 16 fresh process groups per case in alternating order,
1,000 warmups per process. Apple Silicon, Node 24.24.0, Bun 1.5.0
compiled and untrained native JS2. Warmup and loop sums matched with a
runtime seed. Another 180 checks covered zero and odd lengths.
Possible background load from other work applied to both orders.

On main 176baa2ebc, including the direct-call and Acorn changes, the enumeration loop took 16.6% less time across 32 paired samples. The native executable shrank from 544,144 to 526,800 bytes. The two fast-deep-equal 3.1.3 controls show no consistent improvement. Both external engines still lead all three loops.

| Warm loop in ms | main | Revised | Node | Bun | Wins vs main |
|---|---:|---:|---:|---:|---:|
| 400k enumerations | 24.338 | 20.290 | 7.038 | 4.017 | 32/32 |
| 200k reused pairs | 59.121 | 58.907 | 11.568 | 8.338 | 21/32 |
| 200k fresh pairs | 59.189 | 59.602 | 11.632 | 9.576 | 16/32 |

## Queue follow-up, 2026-12-30

The speed lane in run 52686214176 measured Acorn at 51.7 vs 17.3 ms
(WasmGC) and 51.5 vs 18.6 ms (linear). A diagnostic of structuralWriters
found the sequence.set in js.object.try-assign-own. The widened survey
retains Object.assign when a computed read can reach it. Its temporary
sequence uses the property table type, so the global check declined all
receiver layouts. Without the audit or the constructor key the same bytes
were emitted. Keep both safeguards. Register the actual assign helper in
the layout slots, admitting only its private gather write. Preserve all
table replacement checks and test live updates and deletion on both targets.

This exception trusts the helper by identity. Its only direct property
map sequence.set must stay confined to the fresh, unpublished gather
buffer. Any future direct table writes require revisiting this exception.
Cover the independent in-place update and fresh insertion before testing
the inherited-property fallback. The focused speed guard against 176baa2ebc
measured 8.32 to 8.13 ms (WasmGC) and 8.02 to 7.93 ms (linear) locally,
with zero regressions. These results establish recovery on this machine.
