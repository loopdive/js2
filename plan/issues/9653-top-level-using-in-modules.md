---
id: 9653
title: "Prepared: `using` and `await using` at the top level of a module"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
sprint: Backlog
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
related: [8591, 8973, 8722]
---

# #9653 — resources of a module

## Problem

```js
using file = open(); // the top level of a module
```

The Prepared path refuses the module: `'using' declaration without a scope that disposes it in <module-init>`. Its
statements are lowered in separate functions where they are many, so no one body held them. Six test262 files under
`language/statements/using` and `await-using` stop there (measured on 2026-12-26, main a2ba4c3d04).

## Implementation Plan

- `src/ir/modules/module-init-chunk-lowering.ts`: the statements from the first one that awaits already share a body, that
  of a coroutine. The split now also starts at the first resource, and that body is a scope of `dynamic-disposal.ts`; it is
  a coroutine's only if a statement in it awaits. What comes before is lowered in chunks as before.
- The name of a resource is bound as `const` binds it, also in a module: `declarationListKind`
  (`src/shared/var-declaration-lists.ts`) says so for the startup plan, its check and the module bindings, each of which
  read the flags on its own and took `using` for `var`.
- `isResourceStatement` (same file) replaces three copies of the test.
- `src/ir/from-ast.ts`: a resource is stored in its module global, where functions and importers read it.

Quality criterion: one split of the statements for `await` and resources, and one place that says how the IR and the binder read a list.

## Acceptance criteria

- The six files pass.
- Functions and importers read the binding, before its declaration with a ReferenceError.
- A module without resources keeps its bytes.

## Result

- The six files pass, and so do the two that passed before, of the eight for a module's own resources.
- Twelve programs without resources are byte-identical to main.
- A resource whose initializer is a number (`using a = 5`), which is always a TypeError, is refused by name.

## Review

A review with fresh context compared about 50 programs with node 25 and found no wrong answer. Its findings on structure
are fixed: a predicate written three times, a repeated tail in the module initializer, the binder's own copy of the kinds
of lists, a stale comment, and tests for many statements, import cycles and jobs. Left as they are: two readers of the
flags for declarations that no resource reaches (`cjs-rewrite.ts`, `codegen/index.ts`).
