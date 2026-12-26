---
id: 9600
title: "Prepared path: a large program writes a method's call and a named member's access once per name"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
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
- `src/ir/objects/shared-names.ts` decides which names: those spelled by at least 8 member accesses of the program
  (since #9778 a method's calls share from the second on, but for those that look one entry up).
  A shared call costs a hot loop some nanoseconds, so small programs keep their code.
- Methods whose algorithm is short, or that need what only the site knows (`charCodeAt`, `push`, `call`, ...), stay.

Acceptance criteria: the bundle compiles in clearly less time and memory and its recorded session stays byte for byte
node's; the speed guard (Octane, Acorn) shows no loss; one body per algorithm; the ratchets pass without a grant.

## Result (2026-12-26)

Main 29deacffe plus this change, Node 24, 4 cores, one compile per process:

| Program | Before | After |
| --- | --- | --- |
| a small web app on `hono` (44 KB bundle) | 51.0 s, 451,000 IR instructions | 35.8 s, 286,000 |
| Acorn as one file | 28.8 s, 210,000 | 26.7 s, 179,000 |

The 1 MB bundle, measured on 42e7ee0bf (Node 25.9): 427 s, 2.5 GB of live heap and 21.4 MB with this change; main
7ddf802cf under a CPU profiler took 803 s, 5.5 GB and 33.9 MB. Its recorded session is byte for byte node's.

Sharing from four uses on takes 33.8 s for the web app, sharing always 33.0 s. The limit stays at eight, because a shared
call costs `slice` of a string 2.0 times, `Map.prototype.set` 1.4 and `Set.prototype.has` 1.3 times as long in a micro
benchmark; ten other methods are within 11 percent. The speed guard shows no loss: Acorn (WasmGC and linear) and crypto
1.01 times as long, five Octane programs the same code.

With the limit at one, so that every program shares, the 805 proving programs all compile (one with other bytes) and 319
test262 files that call such methods give main's verdicts.

A review with fresh context found an abort where an ordinary object has a proxy as its prototype (set later, by a
literal's `__proto__` or by a class): such an object keeps the ordinary carrier. The site now asks for the proxy kind first. Constructors a site knows by name no longer
share, because their access is shorter.
