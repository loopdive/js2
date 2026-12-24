---
id: 9151
title: "Arrays that hold instances become Wasm arrays of references, with push, pop and length"
status: in-review
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9045, 9099, 9115, 9117]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only; the logic is in `src/ir/classes/proven-array-*.ts` and the `sealed-*.ts` modules.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
  - src/ir/passes/constant-fold.ts
  - src/ir/functions/function-object-lowering.ts
  - src/ir/prepared-program/program-consumer.ts
func-budget-allow:
  - src/ir/prepared-program/program-consumer.ts::materializePhysicalProgram
---

# Arrays of proven instances

## Problem

#9115 makes arrays of numbers Wasm arrays. deltablue's `OrderedCollection.elms`, richards' `blocks` and raytrace's
`scene.shapes` hold instances of constructors that have structs. They stay ordinary arrays, so each element is found by
a dynamic key, and `push` and `pop` are calls through the runtime.

## Implementation Plan

1. **Facts**, `src/ir/analysis/object-flow/proven-arrays.ts` (was `number-arrays.ts`): the same analysis with the kind of
   element as a result, `number` or `value`. It answers three more uses: `push`, `pop` and a store of a number in
   `length`. Null may be the key of a read, never of a store.
2. **Representation**, `src/ir/classes/proven-array-sites.ts` (was `number-array-sites.ts`): one struct per kind with the
   same slots. `proven-array-elements.ts` says how a vector holds an element: an f64 with a hole, or a reference that
   is null for undefined and for a hole.
   Null, where an array can hold it, is the dynamic undefined in the vector.
3. **Several constructors**, `src/ir/classes/sealed-families.ts`: constructors whose instances reach the same accesses
   share a struct type with the fields that all of them have. So an access reads one slot without a test, and a
   reference that can be to any of them has that type. A reference is tested and cast as it is, not as a dynamic value.
4. **Constants kept as properties** (`Direction.FORWARD = 1;`), `src/ir/classes/constant-reads.ts` (was
   `constant-vars.ts`): a read is the number where the types say that the one store came before it.

- **Quality criterion:** one analysis and one set of operations for both kinds; no copy; no new module above 400 lines;
  hooks only in `from-ast.ts`. A program without such arrays keeps its bytes. `sealed-instances.ts` was 420 lines:
  the member access is a module of its own now (`sealed-members.ts`).
