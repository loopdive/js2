---
id: 8639
title: "A class or function in a block with the name of the loop counter is read as the counter"
status: done
completed: 2026-12-25
sprint: Backlog
created: 2026-12-22
updated: 2026-12-25
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
language_feature: loops
goal: correctness
related: [3518, 3760, 8416, 8557]
assignee: "ttraenkler/claude-ir-dependence"
---

# A class or function in a block with the name of the loop counter is read as the counter

Measured on main bec22e0842 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

```js
let s = 0;
for (let i = 0; i < 3; i++) { { class i {} s += (i + 1) | 0; } }
return s;
```

JavaScript gives 0: inside the inner block `i` is the class, `i + 1` is a string, and `| 0` makes it 0. The ordinary and
the legacy path give 6, so they read the counter. The same with `function i() {}` instead of the class. With
`const i = 0.5` in the inner block both are right. Prepared refuses all three.

## Cause

Two separate ones:

1. **The int32 analyses** under `src/ir` match some names by their text, and four of them took a name for the counter or
   int32 local that another declaration hides. Fixed, see below.
2. **The legacy lowering** has its own scope handling: `collectBlockScopedNames` in `src/codegen/statements/shared.ts`, and
   its twin for `switch`, list only the variables of a block, so a class or function declared there does not hide the outer
   local. The IR selector refuses both programs above (`body-shape-rejected`), so the ordinary path runs this code too. It is
   frozen (`plan/method/ir-only-development-freeze.md`).

## Done (2026-12-23)

Two new helpers replace checks that each looked at some declarations only: `loopBodyKeepsElementRead` in
`src/ir/analysis/loop-shape.ts`, for the callers that match `a[i]` by name, and the one list of hidden names in
`src/ir/analysis/i32-coerced-locals.ts`. `tests/issue-8639-hidden-int32-names.test.ts` compares each case with the JS engine.

| Program | JavaScript | before | now |
| --- | --- | --- | --- |
| Prepared: `function i() {}` in the loop's block, `s += (i * 1 + 1) \| 0` | 0 | internal error | 0 |
| `let x = 1; { const [x] = [0.5]; const y = x; … }`, and `for (const x of [0.5])` | keeps 0.5 | cut to 0 | keeps 0.5 |
| the same, stored into an array: `a.push(x)` | keeps 0.5 | cut to 0 | keeps 0.5 |
| `{ let x = 1; … } var x = 0.5` | keeps 0.5 | cut to 0 | keeps 0.5 |
| `a[i]` under an inner `const i = 7`, `const [i] = [7]` or a shorter `const a` | `undefined` | traps | `undefined` |

The last four rows are the ordinary and the legacy path.

## Open: the scopes of the legacy lowering

All of these are right on Prepared where it takes the program, and wrong on the ordinary and the legacy path:

| Program | JavaScript | now |
| --- | --- | --- |
| both programs above | 0 | 6 |
| `let i = 1; try { throw { i: 5 }; } catch ({ i }) {} return i;`, also with `catch ([i])` | 1 | 5 |
| `for (let i = 0; i < 3; i++) { try { throw { i: 0.5 }; } catch ({ i }) {} }` | ends | never ends |
| `{ function i() {} s += i * 1; }` | NaN | 0 |
| in a module: `for (var i = 0; i < 3; i++) { s++; { function i() {} } }` | 3 | throws |

## Acceptance

- Both programs and the rows above give JavaScript's result on the ordinary path, because the IR takes the functions, and a
  test holds them.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/8639.js` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-4.test.ts`); the work is on main with `149e277d70` (2026-12-23).
