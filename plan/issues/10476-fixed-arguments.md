---
id: 10476
title: Project joined key lengths for fixed and dynamic callers
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

Inspect the private arguments convention and its use by dynamic callers. Carry
safe facts from fixed call sites to the consumer, while preserving evaluation,
exception behaviour and the public ABI. Verify against Node and compare the
unmodified clsx object, fresh and mixed workloads with native, V8 and Bun.

## Implementation Plan

The fixed-arity wrapper already uses scalar arguments. Measurements and
prepared IR locate the remaining work inside the nested string producer.
Prove a truthy-key join on dynamic IR before dispatch expansion. Reuse
the counted enumeration's list, presence and induction checks and the
length builder's existing control flow, slot and allocation discipline.
Specialize only the private length copy. Require the iteration key and
induction slot to be dead after the loop. Reuse the ordinary receiver and
data validation of the runtime count reduction. Decline empty selected names,
unusual descriptors and overflow before running any user code.

Acceptance includes both backends, forced misses, observable-key and
separator counterexamples, and paired comparisons against the same source
on main, Bun and Node. Share the nested-builder fixture with the existing
tests and keep the projection separate from builder discovery.

## Verification

TS7, lint, budget, boundary inventory, coercion, oracle and dead-export
checks passed. The nine targeted files passed 282 tests plus two subsequent
constructor cases. Independent review cleared the final slot liveness,
cursor checks, fallback and test fixture changes.

On Apple Silicon, one million unmodified clsx 2.1.1 calls returning a length,
median milliseconds across 48 paired fresh processes after 1,000 warmups
per process. The second argument is a new two-field object, with one field
alternating between zero and one. Startup and build time excluded.

| First argument | Main | PR | Prior | Joint | Bun | Node | PR vs Main | Joint vs Prior | PR vs Bun | PR vs Node |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| false | 30.203 | 18.633 | 26.226 | 18.419 | 17.043 | 15.506 | 48/48 | 48/48 | 1/48 | 3/48 |
| string | 32.252 | 22.329 | 27.711 | 22.317 | 20.336 | 32.466 | 48/48 | 48/48 | 2/48 | 48/48 |
| array or number | 42.695 | 30.867 | 38.361 | 30.648 | 35.897 | 43.809 | 48/48 | 48/48 | 47/48 | 48/48 |

Main is 1a2fab928a. Prior also includes #10259 and #10267, Joint adds the
key join change to Prior. Bun 1.5.0 uses build --compile. Node 24.24.0 uses
its default settings. Both still lead on false plus object. JS2 uses --native.
