---
id: 8668
title: "Prepared IR path: a member of an object literal stored into a typed local aborts its function"
status: done
assignee: ttraenkler/session-e
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: critical
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7687, 8049, 8391, 8492, 8508, 8544, 8633]
---

# #8668 — a member of an object literal stored into a typed local aborts its function

## Problem

`function h() { var o = { x: 1 }; var n = 0; n = o.x; return n; }` answered 1 before #8492 (main 692079df2a) and aborts
since (12dce3d69b, main b7928fa208): "a dynamic value flows into number without a conversion".

Measured 2026-12-23 with a bundle of each commit against Node 22.23.5, each row in a function:

| JavaScript, `var` and `let`              | before #8492 | main  |
| ---------------------------------------- | ------------ | ----- |
| `n = o.x`; `n = n + o.x`, also in a loop | right        | abort |
| `n = Math.sqrt(o.x)`                     | right        | abort |
| `n = "abc".length`, `n = s.length`       | right        | abort |
| `n = g++` with a top-level `var g`       | right        | abort |
| `n = o.x` with `{ x: true }`             | abort        | abort |
| `if (c) n = o.x`                         | abort        | abort |
| `n = o.y; o.x = 5`                       | abort        | abort |
| `n = o.p.x`                              | abort        | abort |
| `n = o.x` of a top-level `var n`         | right        | right |
| `n += o.x`                               | right        | right |

TypeScript lost more, with `const o = { x: 1 }`: `return o.x` with `: number`, `const p: number = o.x`, `p = o.x`,
`plus(o.x)` with a `number` parameter, `return o.x + o.y`, `s = s + o.x` in a loop, and `i++` or `` `ab`.length `` returned,
stored or passed beside the literal. All were right before, all abort. So does an exported function that returns the
function a getter returns (two rows of `tests/issue-3518-native-getter-invocation.test.ts`).

## Cause

#8492 made the literal the dynamic value where it is made. So a function with a literal in it now has a dynamic value,
and the check that no dynamic value reaches a typed slot (`refuseImplicitDynamicFlows`) runs in it. That check asks the
provenance (`source-dynamic-provenance.ts`) of each stored value, and for `o.x` it had no answer of its own:

- the question that widens a local did not count a literal as the realm's value, so `n` stayed a number;
- the question of the check answered "may be anything", though from-ast reads `o.x` as a number there.

The second fact was known (`prepareOrdinaryObjectAccessResolver` plans that read), but only from-ast asked it.

## Implementation Plan

1. An object literal is the realm's value for both questions, as an array literal is. A local that is stored a member
   which is not planned as a number then widens (`{ x: true }`, a written property, `o.p.x`).
2. A read planned to answer a number is a number, for both questions. The local, the result or the argument it reaches
   stays typed. An annotated slot cannot widen, so TypeScript needs this part.
3. The plan of a read is made once per program, in the provenance, and from-ast asks the provenance for it. Before, it
   was made for each unit, and each unit gathered the references of the whole program.
4. The plan asks whether the object's local is widened while another local is being solved, so
   `source-dynamic-locals.ts` keeps its state per solution. A cycle (`o = { x: n }; n = o.x`) counts as dynamic.

Eight neighbours belong to it, because without them the fix leaves or makes a wrong row:

| Part | Without it |
|---|---|
| a call of the unchanged `Math` is a number (`realmMathPlan`) | `n = Math.sqrt(o.x)`, right before #8492, still aborts |
| the length of a typed string is a number | `var o = {}; n = "abc".length`, right before #8492, still aborts |
| `v++` answers a number, as `++v` was known to; a template without a value in it is a string literal | `return i++` beside a literal, right before #8492, still aborts |
| the check knows that a planned getter read has the function type of its plan | `return object.value;` of a getter that returns a function, right before #8492, still aborts |
| a read of a getter that may return the dynamic value is not planned as a number or Boolean | `const o = { get x() { return later; } }; n = o.x` is refused now and would answer a number for a string; `typeof o.x` already answers wrong on main |
| an accessor literal is planned only where its object is just read, as a data literal is: neither a reference nor the `this` of its own code writes, deletes, redefines or passes it on | `const o = { get x() { return 1; }, y: 2 }; o.y = "s"; n = o.y` aborts on main and would answer NaN; `return o.y` already does |
| the property that answers a key is found by its folded name, and a key with a second or an unknown definition has none | `const o = { ["x"]: later }; n = o.x` aborts on main and would answer NaN; `return o.x` already does |
| an unannotated result of values of several kinds (`number \| "a"`) is dynamic | `if (c) return "a"; return o.x;` is right on main and would be refused: "has no Prepared result contract" |

**Quality criterion:** what a member read answers is stated in one place, and both sides ask it. No second list of
"typed" reads.

**Correctness criterion:** the rows of the test file equal node; no file of the before/after sample gets worse.

## Result

Measured 2026-12-23, standalone, each side a bundle (before #8492 692079df2a, main b7928fa208), Node 22.23.5 as the
reference:

- 258 small TypeScript functions, each with a literal and one expression that is stored, returned or passed: 120 compile
  without an abort before #8492, 90 on main, 120 now, the same 120.
- 125 JavaScript programs around the rows above: none is worse than on main.
- Compile time, CPU seconds, medians of separate runs of 7 and 9 compiles: `TypedArray/prototype/reverse/name.js` 25.8 and
  24.7 on main, 25.6 and 25.8 now; `Object/defineProperty/15.2.3.6-4-1.js` 1.57 to 1.98 on main, 1.68 to 2.03 now. The
  spread of one side is larger than the difference. Both modules keep their size to the byte.
- 2 million rounds of a loop, lowest of 7, before #8492 and now: `s = s + o.x` 15.3 and 15.3 ms, `s += o.x` 8.9 and
  8.7 ms, `x = v.x` with a new `{ x: x + 1 }` in each round 73.9 and 71.2 ms.
- test262, before and after: in the pull request.

`tests/issue-8049-prepared-dynamic-widening.test.ts` has a row that reads slot types from the text of the module. It
passed with the slots `p` and `n` of a library function (`__sh_num_toString_radix`), while the program's own `f` and `g`
aborted. The row now names the function with each slot. `g` runs since this change (`n = "abc".length`) and keeps `n` a
number, `h` keeps `picked` a number, and `f` still aborts (below).

## Follow-up: four writers the proof missed

A member read is a number only where nothing but plain reads reach the literal. Four writers escaped that, and the
program answered wrong (main dcad3f4e01, 2026-12-23):

| in a function | JavaScript | before |
| --- | --- | --- |
| `const o = { x: 1 }; with ({}) { o.x = "s"; } return o.x;`, and `delete o.x` there | `"s"`, `undefined` | wrong |
| `const o = { x: 1 }; o.q; return o.x;`, where a getter `q` on `Object.prototype` does `this.x = "s"` | `"s"` | wrong |
| `import { o } from "./a"; o.x = "s";` in another file, a literal with an accessor | `"s"` | wrong |
| `const o = { x: 1 }; delete (o.x as any); return typeof o.x;` in TypeScript | `"undefined"` | wrong |

- The checker binds no name in a `with` body and gives an imported name a symbol of its own. The references now come from
  `identifierValueSymbol` and `deAliasedSymbol`, which find the binding in both. An `import { o }` or `export { o }` alone
  is no use of it.
- A getter on `Object.prototype` gets the literal as `this`. A key the literal does not define is no plain read any more,
  but only in a program that may change that prototype: elsewhere the numbers stay unboxed.
- What a read is part of is now found by `outermostTransparent` and `isStoreTarget`, which look through assertions, instead
  of a scan of its own.

## Left

- A number that goes through a literal and back into the same slot aborts in TypeScript (`x = v.x` with `{ x: x + 1 }`
  and an annotated result). It was right before #8492: #8633, next.
- A tagged template (``o.f`…` ``) hands `o` on as `this`, and `super.x` in a member reads the prototype. The proof takes
  both for plain reads. Neither can answer wrong today, because the compiler refuses the syntax.
- A read of `__proto__` from a literal aborts. From an accessor literal with a `__proto__` member it answered wrong.
- In JavaScript a function that reads a getter's function through its object (`const o = { get v() { return function () {}; } };
  return o.v;`) aborts, before #8492 too: the read keeps the function's type, and boxing it has no descriptor proof.
- `sourceDynamicProvenance` takes ten positional parameters. They become one input object in a change of its own.
- `d -= arr[0]` with an untyped `arr` aborts: a compound with a dynamic right side has no number for it (#7490).
- A top-level `let` that is stored the dynamic value (`let n = 0; n = o.x`) is refused, before #8492 too. #8508 (PR 8547)
  lifts it: merged with this change, all 16 stores of the test file equal Node as top-level `let`s.
- TypeScript rows that were refused before #8492 as well and still are: `return a[0]` of an array literal, `return o.m()`,
  a `string` or `boolean` result read from a literal, a class field.

## Tests

`tests/issue-8668-object-literal-member-reads.test.ts`
