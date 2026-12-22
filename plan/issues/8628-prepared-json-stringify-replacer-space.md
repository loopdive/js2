---
id: 8628
title: "IR path: JSON.stringify with a replacer (function or list) and a space"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-f
depends_on: [8602]
related: [8363, 8142, 8064]
---

# JSON.stringify with a replacer and a space

## Problem

On the Prepared whole-program path `JSON.stringify(value, replacer, space)` ends at the named run-time abort
"JSON.stringify with a replacer or space" for every replacer and space other than `undefined` and `null`. Issue 8363 left
both out. So `JSON.stringify(x, null, 2)`, the usual call in programs, does not run.

## Implementation Plan

Everything stays in `src/ir/program/dynamic-json-stringify.ts` (the shared serializer of issue 8363) until it is too long
for one concern; then the reading of the two options moves to `dynamic-json-options.ts`.

**The options** (§25.5.2 steps 4 to 8), read once by the call, in the specification's order:

- The replacer. Callable (`b.callable`, a proxy too): ReplacerFunction. Else where IsArray (`isArrayValue`, a proxy too):
  PropertyList, a realm array of the names, each once: an element that is a String, a Number, or an object that wraps one,
  by ToString. Anything else is ignored.
- The space. A Number or String object is converted (`unwrapped`, the step Str already has). A Number gives
  min(10, ToIntegerOrInfinity) spaces, a String its first 10 units, all else the empty string.

**The serializer** `__json_serialize` gets the state as parameters: `holder`, `replacer`, `properties`, `gap` and `indent`
beside `value`, `key` and `stack`. `undefined` stands for an absent replacer or list; an empty gap for none.

- Str: after `toJSON` the replacer is called with the holder as `this` and `(key, value)`. The root's holder is a new object
  with the value under `""`, made only where there is a replacer: nothing else can see it.
- JO takes its keys from the property list where there is one, else from the object as today.
- JA and JO write `indent` + gap before each member and `indent` before the closing bracket, and `": "` for `":"`.

A program that never passes a replacer or space must not pay for it: the harness calls `JSON.stringify(v)` in every test.
That call is its own operation (`dyn.json_stringify`). The new steps are written only where the realm holds the function
`JSON.stringify` as a value, which every other call goes through.

**Reuse.** `isArrayValue`, `lengthOfArrayLike`, `getIndex`, `createDataElement`, `callbackCall`, `unwrapped`,
`js.object.string-repeat`, `js.object.string-substring`. No new realm contract and no new native body.

**Left out.** A value that is a proxy (its [[OwnPropertyKeys]] on this path), BigInt's `toJSON`, Date's `toJSON`.

### Acceptance criteria

- The files `built-ins/JSON/stringify/replacer-*` and `space-*` pass, but for those another cause blocks (named here).
- No test262 file is lost among those that mention `stringify`.
- Order of reads, calls and conversions agrees with node.
- One module per concern, no function over the budget, no second unwrapping or IsArray.
- A program with only `JSON.stringify(v)` grows by the added arguments alone (measured).
