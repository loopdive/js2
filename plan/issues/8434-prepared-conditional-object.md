---
id: 8434
title: "Prepared IR path: an object chosen by a conditional has no box"
status: done
completed: 2026-12-22
assignee: ttraenkler/claude-es2025
created: 2026-12-22
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8371, 8468, 8705]
---

# #8434 — `c ? { v: 1 } : { w: 2 }` as the dynamic value

## Problem

`function f(c) { return c ? { v: 1 } : { w: 2 }; }` is refused with "dynamic operation box of a non-primitive value": both arms are objects the realm
just made, raw references of one type, and nothing says what their join holds. `c ? { v: 1 } : 7` and `c ? function () {} : 1` abort at the call with
"ternary branches have different types". `{ a: 1 } && { v: 1 }` has the first gap too.

14 files stop here (2026-12-22, census over the ES2025 list on main `a51e8bc45d` and over `built-ins/Iterator` with #8371): the
`this-plain-iterator.js` file of each iterator helper.

## Implementation Plan

1. `joinsOnCarrier` (`src/ir/dynamic/conditional-carrier-join.ts`, #7686) already decides when the arms of a conditional join on the dynamic value.
   It says so for every pair that no typed representation holds together, and for a raw object reference.
   It asks for the Prepared lane itself.
2. `selectShortCircuit` (`src/ir/control-flow/logical-select.ts`, #8468) asks the same rule for `&&`, `||`, `??` and the logical assignments.

**Code quality.** One rule for both kinds of join; no arm at the box, none in `carrierKindOf`.

## Acceptance criteria

- Conditionals over mixed pairs of object, function, `null`, number, string and boolean agree with node where the result is used as a dynamic value.
- Arms that one typed representation holds (f64, i32, boolean, string) keep it: programs with only such arms keep their bytes.
- No pass lost on at least 300 related files.

## Result

2026-12-22, census (`--harness real`). "After" is this change on main `059edb3e54`, for the 14 files on #8397 `03e9a4c00d`, which has the helpers they call.

| Files                                                          | Before                                      | After                                                                                |
| -------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ |
| The 14 files                                                   | 14 compile errors (over #8397 `01d23274e3`) | 11 pass, 3 fail (`chunks`, `windows`, `includes`: proposals the realm does not have) |
| 514 passing files over all editions                            | 425 pass, 89 negative tests skipped         | the same, 0 lost                                                                     |
| 15 JavaScript and 11 typed TypeScript programs with typed arms |                                             | the same binaries; 4 of the typed ones are refused before and after                  |
| 707 control files                                              |                                             | the same binaries, before: main `059edb3e54` |

**Limit.** The joined value does not flow into a place typed `number` or `string` (`const n: number = o.v`, `g(o.v)` with `g(x: number)`, the result
of a function that is not exported): a named run-time abort, before and after: #8705.

`new (c ? function () {} : function () {})()` throws out of `compile()`, before and after: #8601.
