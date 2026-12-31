---
id: 10615
title: Prove a missing literal read on a primitive receiver
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
sprint: current
goal: performance
related: [10614, 10603, 9025]
assignee: "ttraenkler/codex-astra-primitive-base"
---

## Implementation Plan

Inspect the actual prototype tables before choosing the proof in
fused-property-read.ts. Reuse the existing read base contract and
table checks from hashed-own-absence.ts. Remove duplication between
guards where possible. Require evidence about every prototype, the
key and possible virtual properties, preserve the original Get and
its receiver on doubt. Verify deletion, additions, reentry and
accessors. Compare one common IR build on all three targets with
unmodified npm programs. Require lower warm end-to-end time, including
the cost of each guard, before enabling a new path.

## Implementation

After normalization, the fused constant reader can return undefined for
a primitive whose ordinary base has the initialized realm root as its
direct terminal parent. Require an empty initial bucket for the known
hash in both current tables. On any uncertainty, keep the full Get
with its original receiver. Virtual string keys are excluded by the
existing IR contract. No remembered absence survives a write.

## Simplification

Share hashedBucket with the bounded absence walk and reuse block and
unlessSame from the existing emitter. The proof uses the existing realm
global, needs no cache or new helper call and disappears on forced misses.

## Measurement

[Upstream npm Acorn 8.19.2](https://github.com/js-runtimes/js-runtimes.github.io/blob/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench/programs/acorn.js) on an M5 Max, Node 25.7.0 and Bun AOT 1.5.0. Each warm call runs 20 full self-parses with recursive AST counting. One preparation per variant for all three targets, with the same optimized Linear bytes used for Native. No PGO. Twelve rotating, reversed pairs against bbcfa0e8bc and a byte-identical copy. Warm medians in ms and medians of paired savings, with faster rounds in parentheses. Prior three combines #10335, #10339 and #10342. Only the primitive proof is in this patch.

| Target | Main | This change | Saved | Prior three | All four | Additional saving | Combined saving | Control saving |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Native | 250 | 231 | 6.68% (10/12) | 208.5 | 191 | 9.34% (11/12) | 24.39% | 0.22% |
| Linear | 287.5 | 269.5 | 6.78% (11/12) | 249 | 229 | 9.77% (9/12) | 21.57% | 1.04% |
| WasmGC | 406 | 376.5 | 8.61% (11/12) | 376.5 | 341 | 7.27% (10/12) | 17.18% | 0.63% |

Node took 174.5 ms and Bun AOT 145 ms. Background load varied. The first eight pairs saved 9.3%, 7.8% and 8.5% respectively. The review cleanup reproduced both Wasm modules and the ARM64 disassembly. All 292 processes passed both upstream length and checksum checks. Exact AST and token equality, thread CPU and compiler timings are outside these series.

A separate instrumented Linear run observed 4,836,322 early exits in 4,865,826 normalizations across all caller sites in 40 parses. ARM64 function 1178 grew from 6,044 to 6,248 bytes, with 26 to 23 direct call instructions, 394 to 413 conditional branches, 42 to 32 static stack accesses and the same 128-byte frame. Linear grew by 401 bytes and WasmGC by 266 bytes.

## Review and validation

Independent review identified that counting avoided lookups alone also counted prior optimizations. The test now counts actual returns inside the normalization arm on a separate module. It exercises a hash collision, prototype additions, shadowing, deletion, reentry and throws. 51 tests across six files passed, along with TS7, Prettier, Biome lint, compiler inventory, LOC and function budgets, coercion sites, oracle ratchet and dead exports. Compiler migration remains incomplete.

A separate case inserting an intermediate parent with Object.setPrototypeOf on Number.prototype still reaches __js_value_unsupported_at on both Wasm targets. Reproduced on the unchanged base as well. This case is excluded from the passing count.
