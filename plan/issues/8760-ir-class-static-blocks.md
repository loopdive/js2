---
id: 8760
title: "Prepared IR path: class static blocks"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
assignee: ttraenkler/claude-es2022-class-elements
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
language_feature: class-static-blocks
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8336, 8458]
related: [7446, 8329, 8385]
---

# #8760 — class static blocks

## Problem

`class C { static { … } }` is refused on the Prepared path. #7446 made it so, because the block was dropped silently: the
path had no class value then. It has one now (#7840), with a static initializer that runs the static fields (#8336).

test262 has 69 files with a static block in their text, 65 of them with the feature tag `class-static-block`; 34 of
ES2022's open files need one (list of 2026-12-22).

## Implementation Plan (2026-12-23)

1. **A static block is an element of the static initializer**, as a static field is: `initializerElements`
   (`shared/class-syntax.ts`) lists both in the source's order, and `emitClassInitializer` runs them. No unit of its own,
   and no closure: `return` and `arguments` are early errors in a block, so nothing tells it from a call.
2. **It is a `var` scope.** `shared/var-scopes.ts` (new) owns the two questions "does this node open a function's scope" and
   "does it open a scope for `var`" (a function or a static block). Three modules had a copy of the first
   (`ast-scope.ts`, `annexb-block-functions.ts`, `function-local-var.ts`), and one of the second. `enclosingFunctionBody`
   asks it too, so hoisting, shared cells and block functions treat the block's body as a function's.
3. **The block's code** hoists by `hoistFunctionBody` and lowers in a scope of its own over the initializer's, in
   `from-ast.ts`, beside the field initializer's value. The initializer binds what any of its elements reads from outside,
   so the block's scope leaves out the names the block binds itself.
   The scans that decide whose `var` a declaration is ask the same test: the module initializer's nested `var`s, repeated
   `var` declarations, Annex B's block functions, and the facts on names the program binds nowhere.
4. **Refused by name**: a `super` property in a block (the home object) and a direct `eval`, by the one rule a field's
   initializer has, and a `using` declaration, whose resource nothing disposes yet.
5. **Direct calls**: a block's calls of a top-level function are planned under the static initializer's unit, by the test
   that a field's are (`isInitializerElement`).

Acceptance: #7446's probes agree with Node: an outer `var`, a throw, several blocks in order, a block beside static
fields, `this`, a nested class with its own block, a class expression. No guard file lost; programs without a static
block keep their bytes. Code quality: no second path for static code, one owner of the scope test.

### Three early errors on the way

- `await` in the body of an arrow function inside a static block was an error. The body is parsed without [Await] (§15.3
  ConciseBody), so it is a name there; in the arrow's parameters it stays an error, as `arguments` does in both. Rows in
  both directions, each checked against Node, are in the rule's own test (`issue-6491-r3`).
- `super.x` in a static block was an error. The block has the class's home object (§15.7.11), so the Prepared path refuses
  it by its own name now.
- `await`, `yield` and `arguments` were errors as the key of a pattern (`var { await: x } = o`). Six rules spelled out
  which names are a property's; they share `isPropertyKeyName` now.

## Result (2026-12-23, base bf5a6e1fe2)

| test262 files with a static block | Before | After |
| --- | --- | --- |
| pass | 0 | 32 |
| refused | 39 | 7 |
| negative syntax tests, not run by the census | 30 | 30 |

Guard sample of 554 test262 files on the Prepared path: 360 pass before and after, none lost. The 805 rows of
`scripts/prepared-byte-identity.mts` are identical. The 30 negative files are still rejected by the parser or the early
errors.

The seven refused files: two evaluate a decorator, one reads `super.x`, one uses `arguments` in the methods of a class
expression, and three meet gaps that functions have too (`{ await }` with an unbound name, an untyped pattern parameter
of an async function, `using` in an arrow).

## Limits

- A `super` of a class nested in a static block counts as the block's own, so the outer class is refused. Fields and
  methods have the same rule; it goes with the home object.
- `await` as a field's initializer in a class nested in a static block (`static { class D { x = await; } }`) stays an
  error, though it is a name there.
- A `var` or `let` a pattern binds, written by a closure (`var { a } = o; () => a++`) or read by one where the block
  writes it later, stops the compile by name, as it does in a function.
- `for await` in a static block is accepted, as it is in a plain function; it is an early error in both.
- `using` works in a block once functions dispose their resources (PR 8642).
- An exported class has no class value yet, so its static blocks do not run either.

Tests: `tests/issue-8760-ir-class-static-blocks.test.ts`, and #7446's rows, which assert the behaviour now instead of
the refusal.
