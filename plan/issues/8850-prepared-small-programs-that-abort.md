---
id: 8850
title: "Prepared path: a list of small everyday programs that end at a run-time abort"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: builtins
goal: ir-full-coverage
sprint: current
related: [7914, 8041]
---

# #8850 — everyday reads the realm does not answer yet

## Problem

Found while the object reads of #8668 were built, run again on main 150b81f6e0 (Prepared path, standalone, WasmGC). Each
expression, compared with its value in Node inside a script, ends at a run-time abort. None gives a wrong answer.

| Expression | Node |
| --- | --- |
| `({}).constructor.name` | `"Object"` |
| `"constructor" in { a: 1 }` | `true` |
| `(5).__proto__ === Number.prototype` | `true` |
| `typeof n[k]` with `n = 5`, `k = "toFixed"` | `"function"` |
| `n["toString"]()` with `n = 5` | `"5"` |
| `const f = n.toString; f.call(7)` | `"7"` |
| `x.toString(16)` with the parameter `x = 255` | `"ff"` |
| `[() => 1][0].toString()` | `"() => 1"` |
| `Object.entries({ a: 1 })[0][1]` | `1` |
| `for (k in new Proxy({ a: 1, b: 2 }, {}))` | `a`, `b` |
| `for (k in "ab")` | `0`, `1` |
| `for (k in Object(Symbol("a")))` | nothing |
| `let n = 0; n = f("s")` where `f` returns the `length` of an array | the length |

## Next step

The rows have several causes. Take the abort's name of each row first, then split the ones that share a cause into issues
of their own. A row that another issue already covers moves there.

## Acceptance

Every row answers as Node or names the issue that covers it.
