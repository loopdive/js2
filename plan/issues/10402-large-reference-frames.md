---
id: 10402
title: "Keep oversized WasmGC reference frames small enough for native compilation"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [8757, 9024, 10080, 10390]
---

## Problem

The TypeScript 5.9.3 runtime-dynamic driver at d21992560e97 on Node 25.9.0
arm64 terminates the compiler process in V8 during evaluateStartup. The
instrumented startup copy has SHA-256
`9ffe8be2bc264c404a8dda88bbc809bcd471d4be97f29611607e447204d9eb05`.
Liftoff compiles function 45610, a closure inside module initialization,
from 1,818,178 body bytes with 7,743 locals to 102,801,588 native bytes.
V8 reports “A single code object needs more than half of the code space size”.
A normal Wasm validation pass succeeds before that point.

In an isolated replay, outlining 1,376 conditionals still produced 82,374,356
native bytes and the same fatal error. Moving 7,725 nullable reference slots
into three private arrays gave 31,199,576 native bytes. Leaving the most
frequently accessed slots local reduced this to 26,890,304 native bytes and
grew the module from 145,539,779 to 145,897,014 bytes. Both copies started.
That experiment only tests instantiation of the compiler's internal copy.

## Implementation Plan

Add a physical pass in src/wasm/physical/large-reference-frames.ts next to
shared-locals.ts. In src/compiler/prepared-lowering.ts use it for the
standalone GC program after slot reuse and before stack accounting, so both
startup and execution see the same layout. Reuse the packed list rewrite,
flattened type index and neutral sequence operations. Group repeated nullable
types by their exact heap type. Give each invocation its own zero-initialized
storage. Keep parameters, numbers, non-nullable references and frequent slots
local. Preserve stack effects, instruction positions and nested list sharing.
Acceptance requires one shared read/write lowering for all nullable groups,
no second bytecode walker, unchanged small programs and no dependency on
package names, user code or Node flags.

Use executable Wasm controls for read-before-write, aliases, recursive
calls, nested branches, mixed slots, tee and untouched code, and compare the
compiler with the private-loader child on the original npm workload.
Report cold startup, API answers and warm execution separately where reached.

## Physical representation

Only a standalone WasmGC program can take this path. It needs at least
4,096 locals and 65,536 operations after any slot reuse. Keep slots used
more than 32 times as locals. For each group of at least 256 remaining
references of exactly one nullable type, allocate one array per invocation
and reuse one scratch local of the element type for stores and tees. Group
types are shared across functions. The array does not escape. A separate
top-level readiness check can still return before the first allocation.
An access inside one arm can cause allocation before the whole conditional.

The captured body contains 550,609 encoded instructions including ends.
The three selected groups contain 3,014, 2,228 and 2,157 slots with a
total of 41,547 accesses. Charging five extra instructions for each access
and three per group gives an upper estimate of 758,353 instructions on
this binary. The compiler counts neutral operations and skips the rewrite
above 1,048,576 operations including growth. This bounds expansion without
claiming a fixed native byte limit.

## Focused checks

Independent review identified shared lists being counted only once and
allocation interfering with completed setup removal. Uses now include
the number of paths reaching each list, and storage is created just before
the first top-level instruction that may need it. A second review found
no remaining blocker. Tests include two levels of shared lists, abstract
reference types, aliasing, recursion, initialization and the size limit.

All 76 tests passed in the five suites for slot reuse, evaluated startup,
finished setups, packed code and the frame change. TypeScript 7, Prettier
and Biome lint passed. In a separate stack-overflow suite the recursive
proxy handler escaped as a RangeError. It failed in isolation both with
the change and with the two modified compiler sources restored in memory
from fd71c6b87d49. Both traces show the same Wasm identifier 00106d36
and member read at offset 35119.

## TypeScript 5.9.3 on Node 25.9.0 arm64

The reproducer needs the [private Node setup](https://github.com/loopdive/js2/pull/10185)
at d21992560e97. The frame change itself has no loader dependency. The
standalone dynamic driver asks for the length of the JavaScript emitted
by `transpileModule` with `ModuleKind.ESNext`.

The first integrated pass, before the shared-list and delayed allocation
review changes, reached a result in 2,369.48 seconds under shared load.
Liftoff tracing and capture of the compiler's internal copy were enabled.

| Metric | Before | First integrated build |
| --- | ---: | ---: |
| Internal startup module, bytes | 145,539,779 | 145,854,869 |
| Locals of function 45610 | 7,743 | 350 |
| Encoded body, bytes | 1,818,178 | 2,132,901 |
| Liftoff code, bytes | 102,801,588 | 26,771,296 |
| Internal instance | V8 terminated | started |

The captured internal module has SHA-256
`b6eef19a6d201641105c6742b92c7d800f2bc3079092a82785a4e41d9bee4989`.
The emitted 76,552,839-byte module has SHA-256
`fbd6f945737767c94912c44e4157539f4cd865285675f96f4ad6d84590c9e19e`.
Prepared compilation took 2,323.24 s, total compilation 2,325.46 s.
The optimizer skipped O1 for lack of budget and the binary stayed at O0.
Module compilation took 540.92 ms, instantiation 649.41 ms, the first
call 868.83 ms. There was no separate initialization export. The cold
comparison failed separately on the generated marker for a computed
require in source-map-support and TypeScript.

The first call returned 47 as did Node. In nine alternating groups of
13 operations, warm medians were 8.10 ms for Wasm and 1.42 ms for Node.
The median of paired speed ratios was 0.18× Node with a wide range
(0.036–2.112×). This trace run establishes execution only. For a separate
diagnostic check on the emitted module, subtract adjacent prefix checksums
for batch sizes 0–11 at each seed from −6 to 6. All 143 resulting lengths
matched the pinned Node implementation (47, 48 or 49 characters). The
driver cannot establish equality of the emitted JavaScript texts.

## Final compiler check

Rebuilt on the same machine and loader branch after both review changes.
The capture hook remained active and Liftoff tracing was off. The source
hashes matched the three compiler files of this change. The startup copy
`bf782c2d2067eeb65ae2013e7ded551d48276766c57b190e2b77076df35c4457`
started with the same 350 locals and 2,132,901 encoded body bytes. The
native size above belongs to the first trace only. The delivered Wasm was
byte-identical to the first build. All 143 derived output lengths agreed
again. Neither the dynamic call nor the prefix checks require a JS import.

| Stage | Time |
| --- | ---: |
| Complete diagnostic process | 1,728.35 s |
| Compilation including Prepared IR | 1,685.74 s |
| Prepared part of compilation | 1,684.91 s |
| Wasm module compilation | 294.89 ms |
| Instance creation | 201.74 ms |
| First batch | 198.13 ms |
| Warm Wasm operation | 1.273 ms |
| Warm Node operation | 0.251 ms |

The optimizer reported 301,420 ms remaining for an O1 attempt requiring
at least 459,317 ms, so the module stayed at O0. The paired median of
nine groups of 74 operations was 0.178× Node (range 0.045–0.558×).
The shared machine was busy. The two independent warm medians are
reported separately from the paired ratio. No standalone static or
official refresh run is claimed.

The original driver still stopped at the cold bundler. With the verified
[cold script](https://github.com/loopdive/js2/pull/10196) and this exact
module, all nine fresh-process pairs agreed. The respective medians
were 474.94 ms for Wasm and 115.09 ms for JavaScript, including loading
and the first result. The replay measured a warm ratio of 0.335× Node.
Load changed between runs. These are diagnostic results, with no change
to the public aggregates.
