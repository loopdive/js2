---
id: 8466
title: "Prepared IR path: a write to a const or to a function expression's own name"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7434, 7354]
# 2026-12-22: the write target's third kind (+24 lines) and the storage rule's exception (+2) belong at the switches they
# extend; the reference itself is in lowering/immutable-binding.ts, and the refusals at four write sites are gone.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/modules/module-bindings.ts
---

# #8466 — `const n = 1; function f() { n = 2; }`

## Problem

The write is refused by name. At top level that refuses the program; in a function it aborts the function where the
specification throws a TypeError. A write to a function expression's own name (`(function f() { f = 1; })()`) aborts too,
where sloppy code ignores it.

SetMutableBinding (§9.1.1.1.5) says what happens: step 3, an uninitialized binding is a ReferenceError; step 5, an immutable
one is a TypeError if S is true. S is true for every `const` (CreateImmutableBinding(dn, true), §14.2.3). A function
expression's name is created with `false` (§15.2.5), so only strict code throws there.

Main census of 2026-12-21: 15 files name one of the two refusals.

## Implementation Plan

1. `immutableReference` in `src/ir/lowering/immutable-binding.ts` replaces the refusal: a reference whose read is the binding's
   ordinary read and whose write throws the TypeError, or does nothing for a function name in sloppy code. The scan that finds
   the binding stays in `const-binding-writes.ts`; its function scope is `functionVarEnvironment`, which holds the `var` of a
   sloppy block function too (§B.3.2.1).
2. from-ast's identifier write target gets the kind "immutable". `=`, the compound operators, `++`, `--`, patterns and loop
   heads go through the reference path they have, so the operands are evaluated and an early write reads the
   uninitialized binding first.
3. `storesBinding` is the one question "does this write store?". Both walks of `closure-captures.ts` ask it, so a closure captures
   a `const`, or a function's own name, by value whoever writes it.
4. The storage rule does not ask a `const`'s later writes for their type (`module-bindings.ts`), and a write that throws is no
   store into the binding (`preparedBindingRewritten`), so a class keeps its value where its body writes its name.
5. `+=` on a binding that holds a function or a class reads its source text, which no closure carries: refused by name.

**Code quality.** One reference in place of a refusal at each write site; no arm per operator.

## Acceptance criteria

- Each form of write agrees with node, at top level, in a function, a closure, a block and a loop head.
- No pass lost on at least 300 passing files.

## Result

2026-12-22, main `280badb5e3` (merged in), `prepared-census.mts --harness real`:

| Files | Before | After |
|---|---|---|
| 44 files: the 15 of the census of 2026-12-21, those that write a class's name, and all of `language/` that reassign a function's name or put to a `const` | 0 pass | 19 pass |
| 813 control files over all editions, 106 of them negative tests | 707 compile | the same 707 binaries (this row on main `f1df84e337` with PR 8427) |

590 related tests: the same 46 fail as on main.

The other 25 stop at another cause: async functions and async generators (14), a direct `eval` in the function (4), a class binding that the
program really rewrites (4), object rest in a pattern (2), a second source (1).

**Limits.** Refused by name: `**=` on a `const`, with the other dynamic `**` (#8473); `||=`, `&&=` and `??=`, which the path has for no such
target; a `var` of a function expression's own name in its body; a write behind a dynamic `with` or in a closure inside one.
Ends without a name: `h += "a"` on a `const` whose value's type is unknown and that holds a function, since the text of a function is asked
for at run time; and a `catch` in a generator that reads a member of the caught error, as `null.x` does there on main.
