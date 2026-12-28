---
id: 10290
title: "Preserve tail-call continuations when copying hot Wasm bodies"
status: in-review
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
area: ir
goal: performance
related: [7682, 8430]
---

# #10290 — Preserve tail-call continuations when copying hot Wasm bodies

## Problem

After optimization a direct call at the end of a function often becomes
a return_call. The profile collector misses that edge, and the copier
declines even a tiny ordinary callee with one direct tail exit. The two
cases have different continuations.

## Implementation Plan

- Extend the existing bounded copier in src/emit/hot-calls.ts and its
  collector in tests/dogfood/wasmgc-cold-if.ts. Recheck opcode, target
  and instruction boundary from the current module. Preserve the existing
  training thresholds, hint relocation and code growth limits.
- For a late direct tail site without handlers, copy a non-tail callee
  and return its results. For an ordinary call to a small wrapper, send
  the direct tail result to the end of the wrapper's typed block. Leave
  recursive, indirect and handler-sensitive transfers in place.
- Exercise stack prefixes, branch depths, early returns, exceptions,
  stale profiles and side effects in tests/issue-8430-hot-calls.test.ts.
  Compare full external-input parses, generated code and code sizes.
  Keep the evaluation input out of training.

## Acceptance criteria

- Both copying modes preserve the original function or block continuation,
  side effects and exception boundaries. Conflict, budget and stale-site
  tests do not depend on profile trust.
- Code quality. The collector and copier use one definition of eligible
  opcodes. Ranking and emission share the frame limits and handler rules.
  Reuse the typed block and separate entry setup from instruction rewriting.
- Reproduce the measured module through the compiler and check separate
  semantic builds before and after the optimization. Report total runtime
  and control variation alongside dynamic operation counts.

## Evaluation

On the combined Prepared-IR development build, esbuild and Axios training
profiles selected 27 wrapper sites and one additional late edge. The warm
Acorn 8.16.0 self-parse was reserved for evaluation. An instrumented copy
counted 672,254 direct calls before and 611,500 after, including tail
transfers. The module grew from 1,303,913 to 1,306,303 bytes. Total Wasm
operations increased from 127,339,877 to 127,720,627 due to blocks, branches
and parameter stores. In one ARM64 TurboFan sample, the affected AST
finisher lost just one stack load and one branch. Across 24 common functions
the native instruction area went from 223,696 bytes to 219,328 bytes.

The combined change reduced median thread CPU on the two training inputs
by 1.40% and 2.73% in four groups. In 16 balanced groups of uninstrumented
held-out parses on Node 26.15.1, the median paired change was −0.32% wall
and −0.11% thread CPU. The median absolute deviation between identical
controls was about one percentage point. There is no established speedup
on the held-out input. This optimization is confined to the explicit
hot-call profile path. It leaves the general unprofiled path unchanged.

The independent corpus driver agreed with Stock-V8 on 23 ASTs, 41,890
tokens including EOF, two API cases, three runtime input replacements
and 361 mutation checks at raw, O4 and profiled O4 stages. Four known
Object.setPrototypeOf cases remain outside that mutation count.
