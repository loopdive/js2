---
id: 7835
title: "perf(ir): inline small helpers with structured branches"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-06
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, compiler
goal: performance
parent: 7682
depends_on: []
assignee: "ttraenkler/codex-a"
---

# #7835 — Inline small helpers with structured branches

The first structured-inlining slice of [ADR-0023](../../docs/adr/0023-loop-carried-ssa-and-guarded-speculation.md)
extends the existing direct-call inliner. A helper with a value-producing or statement-level `if`
currently keeps its call because the pass remaps only top-level result IDs and locals.

## Implementation Plan

- Extend `src/ir/passes/inline-small.ts` to count nested instructions in the same budget as top-level
  instructions. Admit `if` and `if.stmt` in small, non-recursive, single-block callees with one final return.
  Cache the size decision, including refusals, by exact unit for the duration of the pass.
- Use the existing exact local-unit call-site walk for both the recursion graph and fan-out count
  so cycles that cross structured arms keep their calls.
- Reuse the IR's shared tree traversal to allocate fresh SSA result IDs throughout each copy.
  Reuse the existing operand rewrite exactly once, then remap each cloned instruction's result,
  slots, source site, and allocation site. The same clone operation handles flat and structured
  instructions.
- Keep the existing caller restrictions and the regular call for functions containing unsupported
  regions, early returns, function-frame instructions, recursion, or a disallowed import boundary.

## Acceptance

- The cloned arms verify with fresh definitions and both calls keep independent slot ranges.
- A Prepared Standalone build emits the structured branch in the caller, validates, and returns
  the same result as JavaScript for both branch outcomes.
- The existing budget, transfer, recursion, and ownership tests pass. Code reuses the bounded
  inliner, scoped operand rewrite, and allocation provenance rules without a second path.

## Verification

Node 25.9.0 on clean main `0e06975d` and the candidate based on it:

- The Prepared Standalone runtime fixture emits a branch in `run` and imports nothing. It returns
  0 for −4 and 7 for 7. The main control emits a direct tail call to the helper.
- The focused inliner, cross-block use, loop-callee, allocation, and source-origin suites pass
  44/44 tests. Direct controls cover independent cloned slots and arm values, separate source
  frames for two forks of one allocation, and both arms counting against the size limit.
- Direct and mutual recursion through nested branches both reproduced unwanted inlining before
  the graph fix. They retain their calls now. The Prepared Standalone recursion fixture retains the
  call in `run` and returns 3 for both 0 and 5.
- On the clean main snapshot, the three new positive controls fail for retained calls or missing
  clones, and the over-budget control passes. The six exploratory failures in the older nested
  caller and host-coercion suites reproduce with the same signatures on main.
- Project TypeScript 7, Prettier, Biome lint, and `git diff --check` pass.

The existing Acorn 8.16.0 Prepared Standalone compiler composition emitted byte-identical Wasm
with and without this patch, with zero abort bodies and zero imports. The raw candidate matched all
23 reference ASTs, the Deno AST, and both complete token traces. This slice introduces branch
cloning for small direct callees. It has no performance effect on this Acorn composition.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `e0b2fcee18` (2026-12-08).
