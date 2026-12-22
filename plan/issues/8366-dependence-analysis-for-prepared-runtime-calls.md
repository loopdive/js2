---
id: 8366
title: "umbrella: dependence analysis on the Prepared path: number loops first, then runtime calls"
status: in-progress
sprint: current
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 7682
related: [2134, 4424, 3673, 7683]
assignee: "ttraenkler/claude-ir-dependence"
---

# #8366 — dependence analysis on the Prepared path

Child of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md) (Acorn at V8 optimizing-tier speed).

## Problem

The effect model (`src/ir/analysis/effects.ts`, #2134) knows two heap facts per instruction: "reads" and "writes".
Every `call` is both. A request on 2026-12-21 asked for a general dependence analysis: data, memory and aliases,
side effects and exceptions, control flow, and loop-carried dependences, then unrolling, SIMD and parallel lexing.
This issue ranks those by measurement and holds the children.

The goal is JavaScript in general, sped up by what only an ahead-of-time compiler can do; Acorn is one test case (user
decision, 2026-12-21). Acorn alone would rank loops last: it has almost none over numbers.

## Order and children

| Step | Issue | State |
| --- | --- | --- |
| Arrays that provably hold only numbers become vectors | #8369, on #8416 (an int32 proof counts per variable) | done: `mixed/matrix-multiply` 91× to 1.7× V8's time, `mixed/sieve` 110× to 2.1× |
| Element indexes in `i32`, checks a proof makes redundant dropped | #8382 | implemented: 0.8× and 1.4× |
| Four iterations of an outer loop at once (unroll-and-jam), on a dependence proof | #8394 | implemented: `mixed/matrix-multiply` 0.56× |
| Backing array and length of a vector held in locals | #8388 | measured: nothing in V8's optimizing tier, 1.2 to 1.4× in its baseline tier and in JavaScriptCore |
| SIMD | with the linear-memory backend | waits for it, see below |
| Threads for loops proven independent | no issue yet | after SIMD |
| Lexer running ahead of the parser | #8367 | no-go, measured |
| Effect class per runtime call, repeated type tests | no issue yet | see "Turning GVN on" |

## Measurement

Main `3a2742efed`, 2026-12-21, pinned Acorn 8.16.0, required Prepared standalone path. Static counts are over the
optimized IR of Acorn as a Script (412 functions, 213,456 instructions).

| Fact | Count | Consequence |
| --- | --- | --- |
| `class.get`, `object.get`, `vec.get` | 0 | alias analysis over struct fields has nothing to act on in Acorn |
| `call` | 39,465 | every property and type operation is one, and every one is a full barrier |
| type tests, boxing and other pure work repeated in one scope | 10,062 | value numbering, no alias facts needed |
| pure runtime calls repeated in one scope | 624 | needs an effect class per runtime call |
| loops | 162 | 97 contain calls with unknown effects, 22 contain no write, 9 read character codes directly |

The repeats come from the legalization of one property read, for example (function `<module-init>__closure_36`):
the same `js.value.is_function(v26)` twice, `is_string(v26)` again inside an arm the test already decided, and
`if is_function then get(2,4,2) else get(2,4,2)` with two equal arms.

### Turning GVN on as it is makes Acorn slower

#4424 left `JS2WASM_IR_GVN` off until the IR path carries a real workload. It now does. Both artifacts pass 23/23
exact AST comparisons and 2/2 public API cases.

| Artifact | Bytes | Thread CPU per self-parse, paired against "off" (forward / reverse group) |
| --- | --- | --- |
| GVN off | 2,979,415 | 1.000 |
| GVN off, second process (control) | 2,979,415 | 0.984 / 0.997 |
| GVN on, 111,737 merges | 2,952,030 | **1.050 / 1.064** |

`tests/dogfood/acorn-prepared-paired.mjs`, Node 24.24.0, 16 and 30 blocks. The machine was shared (load 60 to 90 on
18 cores), so only the paired ratios are used, not the absolute times.

Cause, from the call targets of both artifacts: GVN removes type tests (`__typeof_string` 3,143 to 2,752 sites) but
changes instruction shapes that later WasmGC passes match exactly. `__guarded_method_315_2__views`, a specialized
method copy, goes from 78 call sites to 0, and `__convert_read_number` from 602 to 538.

## Decisions

| Request | Decision | Reason |
| --- | --- | --- |
| Effects of runtime calls | build | the barrier everything else stops at |
| Control dependence: facts from a decided branch | build | repeated type tests |
| Control dependence that decides nothing: equal arms | build | on almost every `this.x` read |
| Calls between compiled functions, field and descriptor reuse | not here | `prepared-call-effects.ts` and `prepared-field-regions.ts` in the open #7682 work do this |
| Loop-carried dependences, unrolling | build, for number loops | #8394; in Acorn only 22 of 162 loops are free of writes |
| SIMD for number loops | on linear memory | WasmGC arrays have no vector load. Hand-written matrix kernels, times as fast as JS: 2.3 without SIMD, 2.5 with SIMD over an `f64` array, 3.4 over a `v128` array, 5.9 in linear memory |
| SIMD in the tokenizer | no | WasmGC arrays have no vector load; #3673 round 34 measured scalar WasmGC at 0.015 ms and the best SIMD lane at 0.028 ms, with about 2.2 characters per token |
| Lexer running ahead of the parser on a second thread | no (#8367) | see "Token pipeline bound" |
| Automatic coroutine splitting | no | adds no CPU parallelism by itself |

### Token pipeline bound

Pinned Acorn in V8 (not compiled Wasm), self-parse as a module, median thread CPU of 40 runs after 40 warm-ups,
Node 24.24.0, 2026-12-21, shared machine. The tokenizer alone takes 3.36 ms of a 6.47 ms parse (52 %), so two stages
can gain at most 1.92×. A tokenizer running without the parser differs in 5 of 41,889 tokens. Handing over three
integers per token through a `SharedArrayBuffer` costs 52 ns per token one at a time and 4 ns in blocks of 256. Worker
start, copying the source text and token values are not included. Lexer and parser share mutable state (`this.pos`,
`this.context`), so this is not something the compiler can derive from unchanged Acorn today.

## Implementation Plan

For the runtime calls; each number-loop child has its own plan.

| Module | Concern |
| --- | --- |
| `src/ir/analysis/runtime-call-effects.ts` | effect class per runtime call, asked by `effectsOf`; an unlisted call stays a barrier |
| `src/ir/passes/gvn-core.ts` | admission that keeps the later shape matches, and facts from decided branches |
| pass or producer (decided by the child) | equal arms become one |

Acceptance:

- Correctness: 23/23 exact Acorn ASTs and 2/2 API cases; no verdict change on the affected Test262 subset.
- Performance: GVN is enabled on the Prepared path only if the paired CPU ratio is below 1 in a forward and a reverse
  group while the control stays within its own spread. Otherwise it stays off and the result is recorded here.
- Code quality: one concern per module, no second splice or walk helper, no budget grant.
