---
id: 8174
title: "Prepared: own keys of a TypedArray, its toString, and an inline {valueOf} into new DataView / new TypedArray abort"
status: backlog
created: 2026-12-19
updated: 2026-12-19
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8168, 7978, 8070]
---

# #8174 — TypedArray own keys, toString and inline `{valueOf}` arguments abort on the Prepared path

## Problem

Found by the adversarial review of #8168 (2026-12-19, branch `claude/ir-arraybuffer-dataview-gaps` on main
ab39d8638), with Node-agreement probes on the Prepared path (standalone). Each of these ends at the run-time abort
(`unreachable`) instead of Node's answer, with or without a detached buffer. They predate #8168:

| Shape | Node |
| --- | --- |
| `Object.keys(t)`, `Object.getOwnPropertyDescriptor(t, "0")`, `for (k in t)` on a TypedArray `t` | its index keys / the element's descriptor |
| `Reflect.ownKeys(t)`, `{ ...t }`, `var { ...r } = t` (they answered an empty list until #8334 made them abort) | its index keys / a copy of its elements |
| `t.toString()` on a TypedArray (`%TypedArray.prototype%.toString` is `Array.prototype.toString`) | the joined elements |
| `new DataView(b, { valueOf: function () { … } })` and `new Int8Array(b, { valueOf: … })`, with the object literal written inline | the converted offset / length |
| `t[0] = { valueOf: function () { … } }` with the object literal written inline | the converted element |

The same conversions through a variable (`var o = {}; o.valueOf = …; new Int8Array(b, o)`) work.

## Acceptance

- Each shape agrees with Node in a `tests/issue-8174-*.test.ts` Node-agreement test, or refuses by name at selection.
- No ES5 pass lost on the 1,200-file sample.
