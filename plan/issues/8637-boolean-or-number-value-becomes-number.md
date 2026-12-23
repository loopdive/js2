---
id: 8637
title: "A value that is a boolean or a number is stored as a number: `n > 5 && n` gives 0 instead of `false`"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: codegen
language_feature: operators
goal: correctness
related: [6798, 6817, 7687, 3518]
---

# A value that is a boolean or a number is stored as a number: `n > 5 && n` gives 0 instead of `false`

Measured on main bec22e0842 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

Valid TypeScript, no cast:

| Program, with `const a = [5]` | JavaScript | Ordinary | Legacy | Prepared |
| --- | --- | --- | --- | --- |
| `const m = a.length > 5 && a.length; m === false` | true | **false** | **false** | true |
| the same, `typeof m === "boolean"` | true | **false** | **false** | true |
| `const m = a.length === 1 \|\| a[0]! + 1; m === true` | true | **false** | **false** | true |
| `const m = a.length > 0 ? true : a.length; m === true` | true | **false** | **false** | true |
| `const m = a.length > 5 && "x"; m === false`, with strings in `a` | true | true | true | true |

`&&`, `||` and `?:` with a boolean on one side and a number on the other give a number, so `false` turns into 0 and `true`
into 1. With a string on the other side the value keeps its type.

## Direction

The value needs a storage that can hold both, as Prepared has it (#7687). The old path is frozen for semantic fixes
(`plan/method/ir-only-development-freeze.md`), so the fix belongs into the IR or into shared code. What only the old path
gets wrong ends with #3518.

## Acceptance

- All five programs give the result of JavaScript on the ordinary path.
- `n > 5 && n` used only as a condition stays as small and fast as it is.
