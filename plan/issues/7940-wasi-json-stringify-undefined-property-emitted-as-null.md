---
id: 7940
title: "WASI/standalone: JSON.stringify writes an undefined-valued property as `null` instead of omitting it"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
language_feature: json
goal: correctness
parent: 7936
related: [6734, 7225]
---

# #7940 — `JSON.stringify({ x: undefined })` gives `{"x":null}`

## Reproduction (main `a9df2da8`, 2026-12-09, `--target wasi`)

```ts
const s = JSON.stringify({ x: undefined, y: 1 }); console.log(s);
// wasi: {"x":null,"y":1}
// node: {"y":1}
```

Array elements are right (`[undefined]` → `[null]`), and a function-valued
property is already omitted (`{ f() {}, y: 1 }` → `{"y":1}`), so only the
undefined *property* case is wrong. SerializeJSONObject (ECMA-262 §25.5.2.5)
skips a property whose SerializeJSONProperty result is undefined.

## Likely cause

Same family as #7225 (a class field holding `undefined` reads back as
`null`/`0`): the object literal's field stores `undefined` in a carrier that
cannot tell it from `null`, so the serializer sees `null`. #6734 lists
"top-level undefined" among the JSON residuals but not this property case.

## Implementation Plan

1. Check whether the struct field for `x` is typed so that `undefined`
   collapses into `ref.null`. If yes, fix the representation (shared with
   #7225) rather than the serializer.
2. If the value is distinguishable, fix the property loop in the standalone
   JSON serializer to skip undefined results.
3. Root test with object literal, class instance and `any` object.

## Acceptance criteria

- `{x: undefined}`, `{x: undefined, y: 1}` and a class with an undefined field
  stringify like node on wasi and standalone.
