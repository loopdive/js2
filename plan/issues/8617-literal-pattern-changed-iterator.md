---
id: 8617
title: "`const [x] = [1]` ignores a changed array iterator on the Prepared path"
status: ready
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: destructuring
es_edition: ES2015
goal: ir-full-coverage
related: [7106, 8126]
origin: "Found by the random array tests of the dense arrays, 2026-12-22"
---

# #8617 — `const [x] = [1]` ignores a changed array iterator on the Prepared path

## Problem

```js
const old = Array.prototype[Symbol.iterator];
Array.prototype[Symbol.iterator] = function () {
  return { next: function () { return { done: true }; } };
};
const [one] = [1];
Array.prototype[Symbol.iterator] = old;
```

`one` must be `undefined`. The Prepared path answers `1`, on `--target standalone` and `--target linear` (2026-12-22, commit
eab8e6d9cd). With the array in a variable first (`const a = [1]; const [one] = a;`) and with `for (const x of a)` the answer is
right.

## Cause (read from the code, not yet proven by a fix)

`src/ir/bindings/literal-pattern-plan.ts` takes the values straight from the literal and never builds the array. Its head comment
says when that is right: only while nobody changes the array iterator, `Array.prototype` or `Object.prototype`. The selector of the
ordinary pipeline refuses such programs (`programPatchesDestructuringRealm`). `src/ir/from-ast.ts` calls `planLiteralPattern` on
the Prepared path without that question.

## Implementation Plan

1. Ask `programPatchesDestructuringRealm` once per program where the Prepared path collects its facts about the program, and
   hand the answer to the place in `from-ast.ts` that calls `planLiteralPattern`. No second analysis.
2. When the program changes one of the three, the literal is built and read through its iterator like any other array. That way
   exists and gives the right answer for an array in a variable.
3. Tests on both targets: the program above, an array pattern inside a parameter, a changed `Object.prototype` with a missing key
   in an object pattern, and an unchanged program whose output stays byte-identical.

### Acceptance

- The programs above agree with JavaScript on both targets.
- A program that changes none of the three compiles to the same bytes as before.
- Quality: one analysis for both pipelines, no second list of what counts as a change.
