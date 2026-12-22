---
id: 8591
title: "`using` declarations on the Prepared path"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8565]
related: [8109, 8459]
assignee: "ttraenkler/explicit-resource-management"
loc-budget-allow:
  # 2026-12-22, #8591: from-ast.ts keeps only the hooks of its own dispatchers (statement list, `for` head, `for-of`
  # step, declaration); the scope itself is `src/ir/dynamic/dynamic-disposal.ts`. The declaration survey gains one fact.
  - src/ir/from-ast.ts
  - src/ir/objects/source-plain-objects.ts
---

# `using` declarations

`using x = resource;` disposes `resource` when the block ends, however it ends. The Prepared path refuses the
declaration, so a program with one does not compile or its function aborts.

## Implementation Plan

### Measurement

Standalone, `TEST262_COMPILER_PATH=ir`, full run of 2026-12-22 on main `e5731fa4c2`: 30 of the 80 files of
`language/statements/using` pass, all syntax tests. 23 files stop at "module-init unit contains a nested var
declaration" (a `using` list counts as `var`), about 10 at the tail statement of a function.

### Target structure

- `src/ir/dynamic/dynamic-disposal.ts`, next to `dynamic-iteration.ts` and in its shape: a scope with `using` declarations
  is a `try` over the existing lowering, with the scope's resources in one slot. The catch disposes them with the
  throw completion, the finally with a normal one, so `return`, `break`, `continue` and a generator's `return` need
  no code of their own.
- `src/ir/program/dynamic-dispose.ts` (#8565) already adds and disposes resources for `DisposableStack`. The three
  helper calls the scope emits expand to the same functions; the list and the error chaining exist once.
- `from-ast.ts` opens the scope where it lowers a statement list, a `for` head and a `for-of` step, and binds a
  declared name as a `const`.
- `src/shared/var-declaration-lists.ts` answers whether a list is `using`, a resource list or immutable. The checks of the
  path that read a `using` list as `var` or `let` ask it, or test all block-scoped flags.

### Acceptance

- Every completion kind, reverse order, one error as it is and several as `SuppressedError` agree with node.
- No scope logic in `from-ast.ts`, no second copy of the disposal, bytes of programs without `using` unchanged.
- No control file loses its pass.

### Not covered

`await using`, and a `using` at the top level of a module, whose statements are lowered in separate functions: both are
refused by name.
