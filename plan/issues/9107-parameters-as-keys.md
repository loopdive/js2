---
id: 9107
title: "IR: a parameter that is the key of a read makes a typed array a general object"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8968, 8993, 9049, 9076]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #9107 — A parameter that takes an element and is a key

## Problem

A parameter without a type is a number (#8886, #8968) if every call passes one, or passes an element and the function
cannot tell a missing one from NaN. A key counted as a use that can, so these stayed dynamic values, and the arrays
they read general objects (2026-12-24, two of the 198 glorp programs):

```js
function hasDom(node, bit) { return (dom0[node] & (1 << bit)) !== 0; }   hasDom(predVal[e], block)
function cross(o, a, b) { return (px[a] - px[o]) * … }                   cross(hull[k - 2], hull[k - 1], i)
```

## Implementation Plan

| Step | Where |
|---|---|
| `T[undefined]` and `T[NaN]` are both missing where `T` is a typed array that has no property "undefined": no store of the program may make it, no prototype has it | `isConverted` in `src/ir/functions/missing-element-uses.ts`, `mayHaveProperty` in `number-parameters.ts` |
| A use behind a test that only a number passes (`k > 0`) sees neither | new `src/ir/analysis/number-tests.ts`, taken out of `reaching-writes.ts` (#9049) |
| No use hands out the array or its prototype: `fill` is a statement (it answers the array), an element is read by a number or missing key, the constructor is only called with `new` | new `src/ir/arrays/typed-array-uses.ts`, asked by `source-number-buffers.ts` too, and `onlyMadeBy` in `number-parameters.ts` |

Reused: `onlyMadeBy` is the walk over the uses of an array that `propertyMayBeMore` (#8993) had, asked by both.

**Acceptance:** every program answers what the JS engine does; no program of the byte-identity corpus changes; the two
programs are faster.

## Result

Best of 8 runs, WasmGC, shared 4-core cloud machine, Node 22.24.0, 2026-12-24, on top of #9049, #9076 and #9092:

| Program | before | after | V8 |
|---|---|---|---|
| bytecode-dominance-frontier | 134.7 ms | 10.4 ms | 3.2 ms |
| monotone-convex-hull | 21.8 ms | 2.5 ms | 0.8 ms |

All 198 programs answer right (WasmGC); their time divided by V8's, geometric mean, is 3.4x.

Left for later: functions that return an element.

## Checks

- `tests/issue-9107-parameters-as-keys.test.ts`, on both backends. Each guard broken on purpose (the property, stores, the
  arm of a test, the name tested, `fill`, a key that is a string, uses of the constructor) fails tests.
- 805 programs of the byte-identity corpus: no difference from the base. 530 tests of the files that ask the same
  analyses pass.

## Review

One review by an agent with fresh context, verdict NO on correctness and quality. Fixed, each with tests: a property made
through what `fill` answers or a method read by its name, and one made on `Int32Array.prototype`. Both gave a wrong answer
here, and with a string as the property already on main (#8993). Also a test that could not fail, a needless condition and
two unclear names. The fixes had no second review. A program that reads `globalThis.Int32Array` stops with an error, on
main as well.
