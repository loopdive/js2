---
id: 7671
title: "Prepared IR path: OrdinaryToPrimitive answers \"[object Object]\" where node throws or answers otherwise"
status: done
completed: 2026-11-29
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7574, 7580]
---

# #7671 — wrong values in the `js.object.has`-miss path of OrdinaryToPrimitive

## Problem
Two programs give a **wrong value** on main (hard rule: never a wrong value). Both go through `src/ir/program/ordinary-to-primitive.ts:ordinaryToPrimitive`, in the branch that answers `"[object Object]"` when a `js.object.has` lookup misses and the program does not hold the Object family.

| Program | node | Prepared path |
|---|---|---|
| `var a = Object.create(null); var o = Object.create(a); String(o)` | TypeError | `"[object Object]"` |
| `delete Error.prototype.toString; String(new Error("x"))` | `"[object Error]"` | `"[object Object]"` |

With `var O = Object;` in front (the family is held) the second answers correctly and the first refuses. Found by the round-3 reviews of #7574 and #7580 (2026-11-28); present on main before those changes.

## Acceptance
- Both programs answer as node, or refuse / take the run-time abort — never a wrong value.
- The miss path never invents `Object.prototype.toString`: it follows the real prototype chain (null-prototype chains of any depth end in TypeError; a deleted method falls through to the next one on the chain).
- Programs that do not reach the miss path are byte-identical to main.

## Implementation Plan
**Cause.** Where the program does not hold the Object family, the realm's root holds no `toString`, so a `js.object.has` miss is read as "the answer is Object.prototype's own" and answered with the constant `"[object Object]"`. That constant is right only while two things hold, and a program can break each:
1. the object's chain ends at the root — a folded `Object.create(…)` call builds chains that may not;
2. the object's tag is "Object" — a `delete` can take `toString` off a held built-in prototype (Error.prototype, a wrapper's), whose objects carry another tag.

The root cannot be named on this path: reading `%Object.prototype%` makes the realm hold the Object family (its `constructor`, `toString`, `valueOf` become function objects on the root) while the legalization still emits for a program that does not hold it, so the two would disagree. So the walk "does the chain reach the root" is not available here, and case 1 takes the run-time abort.

**Structure.**
- `src/ir/source-plain-objects.ts` (the one source walk): two facts on `ProgramObjects` — the source deletes a property; it calls the folded `Object.create`.
- `src/ir/program/ordinary-to-primitive.ts` (owner of the rule): the miss arm of an object asks one optional builder, `rootToString`, for Object.prototype.toString's answer as a carrier, and finishes it with `answer.primitive` — the same shape the held path's built-in answer has. Without the builder (neither fact holds) the constant stays, so every other program keeps its bytes.
- `src/ir/program/dynamic-value-chains.ts` (where the builders are assembled): `rootToString` is the run-time abort where the chain may not end at the root, else `tagAnswer` (`dynamic-builtin-methods.ts`, the tag algorithm the held path and the folded tag already use). No new walker, no new tag table.
- `src/ir/from-ast.ts` untouched.

**Quality criterion.** One optional builder and one arm; no second tag algorithm; no new file; `from-ast.ts` line count unchanged; functions stay under 80 lines.

**Correctness criteria.** Both programs of the table stop answering a wrong value (the first aborts at run time, the second answers `"[object Error]"`); a probe matrix against node (null-prototype chains, deleted / replaced / non-callable conversion methods, every hint, with and without the family held) has no wrong row; programs without `delete` and without `Object.create` are byte-identical to main.

## Result (2026-11-29)
**Fix.** `ordinaryToPrimitive` keeps the constant only where it is provably right. `ProgramObjects` gained two source facts (`deletes`, `createsFromPrototype`, one walk in `source-plain-objects.ts`); the miss arm asks the optional builder `rootToString`:
- the program deletes a property → Object.prototype.toString's real answer, the object's tag (`tagAnswer`, shared with the held path and the folded tag), finished by `answer.primitive`;
- the program calls the folded `Object.create` → the run-time abort ("ToPrimitive of an object without a toString, in a program whose Object.create may leave a chain without the root"), because the non-held realm cannot name the root to walk to it;
- neither → the constant, unchanged bytes.

| Program | node | before | after |
|---|---|---|---|
| `var a = Object.create(null); var o = Object.create(a); String(o)` | TypeError | `"[object Object]"` | run-time abort |
| `delete Error.prototype.toString; String(new Error("x"))` | `"[object Error]"` | `"[object Object]"` | `"[object Error]"` |

**Probes against node (fresh realm, each agreement with a wrong twin), 69 programs.** Sources of main: 33 right, 6 aborted, 14 refused, **16 wrong**. This branch: 39 right, 16 aborted, 14 refused, **0 wrong**. The shapes: null-prototype chains of depth 2–3 with and without `toString` / `valueOf` at each level; deleted, replaced and non-callable methods on Object.prototype, Error.prototype, Number / String / Boolean.prototype, Array.prototype and Function.prototype; `String(o)`, `"" + o`, `o + 1`, `+o`, `o == "x"`; with and without `var O = Object;`. Refusals are unrelated front-end limits (template substitution, array literals, `String(f)` of a closure, `Math`, `JSON`, `Date`, RegExp).

**What the abort costs.** A program that calls `Object.create` and converts an object whose chain does end at the root, with no `toString` on it, now aborts where it answered `"[object Object]"` (`String(Object.create({}))`). A sample of 51 test262 files that call `Object.create` (every 8th of `built-ins/Object/create`, plus 15 from `defineProperty` / `Object.prototype` / `String.prototype`) has the same verdict on main's sources and on this branch (34 returned, 6 aborted, 11 refused).

**Follow-up, not done here.** Answering those programs needs the realm's root on the non-held path (a chain walk to it), which today makes the realm hold the whole Object family. Holding the family whenever the source calls `Object.create` would answer them, at the price of changing the bytes of every such program.

**Bytes.** 9 Prepared programs that compile (the `assert.js` + `sta.js` prelude twice, `String({})`, an object's `valueOf`, a caught error's `String`, closures, the held family, a wrapper, a lone `delete`) and 4 ordinary programs × gc / standalone: sha256 identical to main's sources.

**Tests.** `tests/issue-7671-ordinary-to-primitive-miss.test.ts`: 7 node agreements (each with a wrong twin) and 7 run-time aborts, 77 s.

**Size.** `src/ir/from-ast.ts` 17044 lines before and after; `ordinary-to-primitive.ts` 175 → 188.
