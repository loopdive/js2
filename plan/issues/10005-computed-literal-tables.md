---
id: 10005
title: "Build object literals with computed values in one step"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: backend
language_feature: object-literals
goal: npm-library-support
sprint: current
related: [9772, 9775, 9860]
---

# #10005 — Build object literals with computed values in one step

## Problem

`populateLiteralTables` writes the property table of an object literal at once instead of defining one property after
the other. It only recognised a literal whose object stays on the stack (`local.tee`) and whose values are loads or
single calls. The literals of real packages look different:

```js
tokens.push({ type: "word", sourceIndex: pos, sourceEndIndex: next, value: token });
return { r: r * 255, g: g * 255, b: b * 255 };
```

On main 650081626 none of the 9 literals with four plain values in `postcss-value-parser` used the table. Creating
objects took 32 and 46 % of the time of its two sample calls, and 24 to 37 % in kind-of, react-is, tinycolor2 and
dayjs (V8 profiles, main 2e9780cee, 2026-12-27).

## Implementation Plan

- New module `src/backend/wasmgc/program/fresh-literal-definitions.ts`: finds the definitions that follow a literal's
  allocation, with whatever code stands before each and computes its value. The condition is that none of this code can
  see the object: it does not name the object's local, does not leave the instruction list, and, where a handler of the
  same function is around it, cannot throw. A definition is recognised by the height of the stack.
- `literal-tables.ts` keeps that code where it is, stores each value in a local, and makes the object behind the last
  one. Values that hold literals themselves are handled first and use other locals.
- `stackEffect` (the table of `operandStart` in `operand-start.ts`) learns the object operations. `privateCallEnd`, the
  special case for one call, goes away. `emptyStack` and `operandPlace` keep narrower tables of their own: with the
  wider one they would outline other code, which is a change to measure by itself.
- `escaped` moves from the cursor pass to `wasm/model/branch-targets.ts`, because three passes ask it now.
- A literal with more keys than the first table holds gets the larger table at once, as class fields already do.
- Class fields keep their narrower rule: their initializers can see the object.

Acceptance: equal results on both backends for effects, exceptions, nested literals, generators, handlers and unusual
keys; the literals of the example packages all use the table; no sample call slower; no duplicate of the matcher.

## Result

65 packages of the npm page, each built with main 650081626 and with the change (2026-12-27, Node 25.9.0). 36 packages
change, together 10,816,424 to 10,819,901 bytes after wasm-opt (+0.03 %). Their 73 sample calls, both builds
alternating in one process on a machine that also ran tests: 1.026x faster in the geometric mean, none reproducibly
slower.

| sample call | faster |
| --- | ---: |
| postcss-value-parser, two calls | 1.26x, 1.21x |
| react-is `isElement` | 1.23x |
| tinycolor2, three calls | 1.12x, 1.10x, 1.20x |
| ms, third call | 1.11x |
| object-assign, define-properties | 1.09x, 1.09x |
| clsx, dlv, bytes, dayjs, extend | 1.05x to 1.08x |

In postcss-value-parser, react-is, tinycolor2 and dayjs every literal with a known key uses the table; only behind the
32nd key of a literal do the ordinary definitions follow.

A table costs more code than the calls it replaces: a function of nothing but literals of four values doubles in the
text form. In the packages this is paid back by the calls that go away.
