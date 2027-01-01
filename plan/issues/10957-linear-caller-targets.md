---
id: 10957
title: Measure guarded early method targets in the linear TypeScript checker
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: compiler
goal: npm-library-support
related: [10864, 10954]
---

## Implementation Plan

Compare a guard at the original call with the aggregate indirect target
profile. Train on one complete TypeScript 5.9.3 check and emit invocation.
Count all entries, including those with no indirect continuation. Check every
answer against the benchmark reference. Separate the integrated linear
module from the archived native build. Never transfer raw slots across builds.

For a diagnostic variant, retain the dispatcher's callable check and
unchanged miss path. Preserve the actual closure, receiver, argument count,
missing arguments, tail semantics and exception restoration. Restrict exact
slot use to a private, fixed table. Compare to the same module without
the transformation. Inspect what work remains before deciding to change
production lowering.

Any production version belongs in linear lowering alongside the existing
method result specialization. Reuse its function table and signature
contract, avoid a second dispatcher implementation, and bound code growth.

## Decision

Keep the existing dispatcher. In a controlled native experiment an early
target check and small-body imports removed many indirect calls but only
0.27% of retired instructions. The executable grew by 52,832 bytes.
There is no reliable elapsed-time improvement. The next experiment should
address the work before this boundary or prove which hidden invocation
state the callee actually needs. A hit rate cannot justify another wrapper.

## Measurement method

The two builds have different slot numbers and traffic. Count both from
scratch. In a diagnostic copy of linear Wasm, assign each direct call or
tail call to a method dispatcher an ID based on caller and byte offset.
Pass the ID in a second memory, take it into a fresh frame local at entry
and clear the transfer immediately. Count every entry. Before each indirect
call record the local, indirect offset and table index. Verify selection
against an independent histogram without caller IDs, including initialization.
The output reader must add no calls. Compare all 21,738 UTF-16 code units
on each of three invocations, including all emitted JS and the count, first
and last diagnostic.

Train on the first invocation. Select a single slot with at least 95% of
at least 100 entries. On each of two identical repeats at 9875beb1e2e5
(30-file graph, raw Wasm SHA-256 prefix 9aae8b4aa15c784b), 255 physical
caller sites predict 265,986 of 266,179 entries correctly. In the shared
dispatchers the same rule finds seven sites covering 67,190 of 67,992.
Of 445,523 dispatcher entries, 424,120 continue indirectly. The rest are
part of the denominator for caller selection. Shared Wasm helpers can
combine several JS sites. This measures repeated input only.

## Archived native experiment

Use the 29-file graph at fa140b988e28 (raw Wasm 43fb99bedc14fe3e,
LLVM profile beed4a43a3089942). Here 445,522 of 445,523 entries continue
indirectly. The same selection rule yields 287,286 hits at 265 sites.

1. Match the complete ordered sequence of method dispatcher names and
   ordinary versus tail calls per origin against the unsplit LLVM units.
   Use units 8, 5 and 2, at most two actual arguments, no excess arguments,
   at most four formal arguments and equal arities for tail calls. Require
   the actual lifted signature. This selects 46, 62 and 2 sites respectively.
2. Redirect each of these calls to an ABI-identical declaration before
   recompiling each whole unit once. Keep LLVM 22.1.8 profile errors fatal.
   The original uses the untouched objects. All three other builds share
   the same redirected objects. The forwarding control immediately tail
   calls the original dispatcher.
3. For the guard, copy the matching dispatch body with the original
   callable range check before loading the slot. Check the exact slot and
   current code pointer before any state change. On a miss tail call the
   original with all operands unchanged. On the hit use the constant slot
   and direct target in the matching arm. Preserve signature validation,
   actual closure, receiver, arguments, stack and exception handling.
   This experiment depends on the checked private table and synchronous
   single-threaded module. It cannot be applied to arbitrary Wasm.
4. In the inline variant also supply 18 target definitions with at most
   128 raw body bytes as available externally. Optimized LLVM IR no longer
   contains the direct call in 37 of the 110 wrappers, representing 74,628
   hits. This is inlining into a specialized wrapper, after JS argument
   evaluation. It does not expose the body to the original caller.
5. A separately counted executable matched every selected site's Wasm
   hits and misses during initialization and twelve check-and-emit calls.
   Each call took 161,728 hits and 177 misses. Verify twelve consecutive
   answers per native binary before and after timing. Timed processes
   check every length and the last native answer or all JS answers.

## Results

Apple M4, three balanced blocks of six process orders, 18 groups, 108
processes. Times are medians in milliseconds. Warm uses each process's
mean of calls 5–12. Initialization and the output reader are outside
these calls. The process column includes startup, twelve calls and
verification. Native and JS verification work differs as described above.

| Version | First call | Warm | Process | Executable bytes |
|---|---:|---:|---:|---:|
| Node 25.9.0 | 106.05 | 26.04 | 580.64 | |
| Bun AOT 1.5.0 | 18.86 | 13.25 | 181.16 | |
| LLVM original | 28.89 | 28.31 | 373.75 | 150,817,112 |
| Forwarding control | 29.96 | 28.52 | 371.64 | 150,820,296 |
| Guard | 28.93 | 28.13 | 373.68 | 150,853,432 |
| Guard and imports | 30.07 | 27.76 | 371.34 | 150,869,944 |

The median paired warm change against the original was +0.26% for the
guard and −1.07% with imports. With imports 11 of 18 groups were faster.
The descriptive 95% bootstrap interval over paired groups was −4.63%
to +4.38%. Paired retired instructions fell 0.27% and cycles 0.60%.
Another build ran concurrently (one-minute load 7.56–10.84). These
are diagnostic measurements, not a result for current main. Recompiling
the three caller units took 43, 65 and 73 seconds under load. This run
did not measure a full rebuild or memory consumption.
