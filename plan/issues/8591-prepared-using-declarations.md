---
id: 8591
title: "`using` declarations on the Prepared path"
status: done
completed: 2026-12-23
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

## Result

61 of the 80 files of `language/statements/using` pass on 2026-12-23 with main `066892b20c`, 30 in the full run on main
`e5731fa4c2`. 27 of them are negative syntax tests, which the change does not touch; of the 53 others 34 pass, 3 before.

Defects of shared code that came up and are fixed here:

- **A generator lost a value it had read inside a `try`**: its own issue, #8714. Without it a generator's resources were lost
  when `throw()` ended it.
- The check of literal `eval` texts knows now that a `using` at the top of a Script is a SyntaxError (§14.3.1.1).
- **A program without a function value could not call through the dispatcher.** Its closure setup was planned only for
  a program with closures, so a disposal had nothing to call. The setup now follows the calls themselves
  (`planNativeSourceClosureRequirements`, #8737).
- **The early errors of `let` and `const` missed `using`**: the name `let`, a catch or function parameter of the same
  name, a `var` of the same name in a `for` body, and in a loop head a pattern or a missing initializer. Fifteen checks each tested two flag bits; they now ask
  `isVarDeclarationList`, and the special arms for `using` that repeated them are gone.

A `using` whose name shadows a variable in scope is refused, by the one check `let` and `const` have
(`refuseRedeclaration` in `from-ast.ts`): the scope would answer a read before the declaration with the outer variable.
#8532 is to lift it for all three.

The 19 files left:

| Files | Why |
| --- | --- |
| 9 | a read before the declaration (TDZ), which aborts for `let` and `const` alike |
| 1 | `syntax/using-outer-inner-using-bindings.js`: a name that shadows another (#8532) |
| 4 | a module or a top-level `using` in one |
| 2 | async functions and async generators (#8333, #8459) |
| 3 | one each: completion value of `eval`, a `Symbol.dispose` key on a generator function, `await` as a name |

## Merge with the queue train, 2026-12-23

`namesSymbol` was set wherever the realm held the Symbol family, also in a program without a `using`: one that lists the
own keys of `RegExp.prototype` then aborted at `match` and `replace`, because the set of replaceable RegExp methods was
not planned with it. Now a `using` declaration itself sets it (`tests/issue-8547-prepared-own-keys-of-builtins.test.ts`
covers the listing). After the merge 62 of 80 `using` files and 83 of 93 `DisposableStack` files pass on the IR path.
