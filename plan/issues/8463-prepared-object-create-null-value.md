---
id: 8463
title: "Object.create(null) whose result is used makes its unit an abort body"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: xs
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [3518, 8341, 8372]
assignee: "ttraenkler/session-e"
---

# Object.create(null) as a value

Found by #8372. On the Prepared path a program that calls `Object.create(null)` in a unit and uses the result

```js
function f(n) { var o = Object.create(null); o.v = n; return o.v + 1; }
var out = f(4); if (out !== 5) throw 1;
```

compiles, and `f` traps: its body is the run-time abort ("dynamic operation box of a non-primitive value has no
Prepared intrinsic"). At top level the same refusal is a compile error of the whole program. Reproduced 2026-12-22 on
main `999d893268`.

## Why no test262 file shows it

The front end lowers the call to the realm's `js.object.create-null` only where it proves `Object` unchanged in the
whole program (`prepareObjectCreateResolver`, #3518). A read of `.constructor` anywhere revokes that proof, and
`assert.js` has one, so every test262 file takes the other route, the `Object.create` static, which works. A program
without the harness is on the broken side, which is what a library compiled on its own is (#8341: the Temporal
polyfill's option helper calls `Object.create(null)`). `temporalHelpers.js` and the Temporal tests of the edition do not.

## Implementation Plan

`carrierKindOf` (`src/ir/program/dynamic-value-kinds.ts`) is the one answer to which kind of value a box holds. It
names the realm calls that answer an ordinary object, `create-default` and `create-error`, and lacks `create-null`.
Add it. No new module, branch or helper; the front end and the backend already serve the call.

### Acceptance criteria

- The repro returns; a null-prototype object is read, written, enumerated, compared, deleted from and converted
  (TypeError) as in node.
- Quality: the feature list stays the single place that names these calls.

## Result

One feature name. `tests/issue-8463-object-create-null-value.test.ts` runs the repro and the operations above against
node, in a function and at top level; both cases failed before the change.

Not changed: `"toString" in Object.create(null)` stops at the realm's named abort for keys it does not model
("property presence can depend on unpopulated realm properties"), on both routes.
