---
id: 9600
title: "Prepared path: a large program writes a method's call and a named member's access once per name"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [8538, 8585, 8863]
---

# #9600 — One function per property name

## Problem

A bundle of 1 MB (a QUIC server with its crypto packages, 24,209 functions) takes 803 s and 5.5 GB of live heap to compile
and becomes 33.9 MB of Wasm (main 7ddf802cf, 2026-12-25, 4 cores). The profile is flat: time and memory follow the size
of the IR. Counted by operation, `legalizeDynamicValues` adds 5.0 million instructions:

| Operation | Instructions | Sites |
| --- | --- | --- |
| calls of a method whose name a built-in has | 2.2 M | `set` with 2 arguments: 277 sites of 1,210 each; `slice` with 2: 109 of 2,346 |
| reads of a named member | 1.08 M | 25,494 of 43 |
| reads by a computed key | 0.40 M | 4,615 of 86 |
| writes of a named member | 0.27 M | 2,910 of 91 |
| writes by a computed key | 0.26 M | 1,617 of 161 |

A method's call writes the algorithm of every built-in of that name at each site. A named read or write is short where the
shared read base and [[Set]] apply (#7756, #8090), which a program that holds a `Proxy` switches off.

## Implementation Plan

- `src/ir/program/dynamic-shared-named-access.ts` describes the functions, in the shape of the other shared functions
  (`src/ir/objects/shared-functions.ts` lifts them): `call` per name and argument count, `read`, `write_throw`,
  `write_ignore` per name.
- The body of each is what the site wrote: `methodCallByName` (`dynamic-prototype-methods.ts`), `namedRead` and
  `namedWrite` (`dynamic-member-access.ts`). No algorithm has a second copy.
- A named read or write off an ordinary object stays at its site; every other receiver goes to the function. Only sites
  whose receiver may be a proxy share; the others are short already.
- `src/ir/objects/names-used-often.ts` decides which names: those spelled by at least 8 member accesses of the program.
  A shared call costs a hot loop some nanoseconds, so small programs keep their code.
- Methods whose algorithm is short, or that need what only the site knows (`charCodeAt`, `push`, `call`, ...), stay.

Acceptance criteria: the bundle compiles in clearly less time and memory and its recorded session stays byte for byte
node's; the speed guard (Octane, Acorn) shows no loss; one body per algorithm; the ratchets pass without a grant.

## State (2026-12-26, paused before a pull request)

Measured on main 42e7ee0bf plus this branch, 4 cores, Node 25.9:

| | Before (7ddf802cf, with a CPU profiler) | This branch (no profiler) |
| --- | --- | --- |
| Compile time of the bundle | 803 s | 427 s |
| Highest live heap after a collection | 5.5 GB | 2.5 GB |
| Wasm | 33.9 MB | 21.4 MB |

The recorded session of the bundle is byte for byte node's. The 805 proving programs keep their bytes. The speed guard
against 42e7ee0bf: Acorn 1.01 times as long (WasmGC) and 1.01 times as fast (linear), crypto 1.00, five programs the same
code. In a micro benchmark a shared call costs `slice` of a string 2.0 times, `Map.prototype.set` 1.4 and
`Set.prototype.has` 1.3 times as long; ten other methods are within 11 percent.

Open before a pull request:

- Main without a profiler, for a fair comparison of the time.
- The proving programs and test262 rows with `OFTEN = 1`, so that every program shares: a gap in a shared function's
  body may refuse the whole program where a site refused only its own function, and a constant argument (the radix of
  `toString`) is not known in the shared body.
- The review with fresh context.
