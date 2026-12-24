---
id: 8937
title: "Plain compile() gives wrong answers for everyday programs that the IR path gets right"
status: ready
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
complexity: L
feasibility: medium
reasoning_effort: medium
task_type: bug
area: codegen
language_feature: n/a
goal: ir-full-coverage
sprint: current
related: [8933, 8934, 8935, 8936, 8991, 8992]
---

# #8937 — plain compile() gives wrong answers for everyday programs that the IR path gets right

## Problem

Found on 2026-12-24 by comparing random programs with Node (main `93444e9a1`). The npm package offers only the ordinary pipeline, `compile(source, { target: "standalone" })`. The programs below differ
from Node there. The Prepared path gets all of them right on both backends, except `(0, o.f)()`, which it refuses, and the last five rows (see below the table). Each one marked "yes" is also wrong in the
published 0.71.0, so none of those is a new regression. `optimize: 3` gives the same wrong answers wherever both were run.

Some answers depend on the code around them ("in this form"): a shorter program with the same operation can be right.

| Program | JavaScript | js2 | In 0.71.0 |
| --- | --- | --- | --- |
| `g = [1, 2, 3]; g.push(...[4, 5])` | 1,2,3,4,5 | 1,2,3,NaN | yes |
| list reversal: `const n = h.n; h.n = r; r = h; h = n` on class instances | reversed | trap "illegal cast" | yes |
| `const cur = { v: 1, p: null }; cur.p = prev; prev = cur` in a loop | linked | `p` stays null | yes |
| `m.set(k, { n: (m.get(k)?.n ?? 0) + i })` in a loop | sums | the old value is lost | yes |
| `o = { a: 1 }; k = "a"; o[k]++; o.a` | 2 | 1 | yes |
| `a = [1, 2]; a[1] = "x"; a[1]` | "x" | NaN | yes |
| `v = [4, 5]; v[7]` | undefined | NaN | yes |
| `[5, 12].find((x) => x > 99)` | undefined | NaN | yes |
| `a = [1, 2]; for (const i of [0.5, NaN]) s += a[i]` (in this form) | undefined | 1 | yes |
| `(b) => { b[3] -= 1; return b.length + ":" + b[3]; }` for `[5, 6]` (in this form) | 4:NaN | 2:undefined | yes |
| `a = [1, 2, 3]; delete a[1]; a.join()` | 1,,3 | 1,2,3 | yes |
| `g = [1, 2, 3]; g[6] = 9; g.join() + (4 in g)` (in this form) | false | true | yes |
| `a = [1, "a", null, true]; a.join("-")` (in this form) | 1-a--true | 1-a-null-true | yes |
| `Array.from({ length: 2, 0: "a" }).join()` | `a,` | `a,undefined` | TypeError |
| `t = new Float32Array(2); t[0] = 0.1; t[0]` | 0.10000000149011612 | 0.1 | yes |
| `t = new Int32Array(4); t[NaN] = 1; t[1.5] = 1` | no change | writes elements 0 and 1 | yes |
| `1 - new Int32Array([5, 6])[9]` | NaN | 1 | yes |
| `a = new Int32Array(1); a[0] = 2147483647; a[0]++; a[0]` | -2147483648 | 2147483647 | yes |
| `w = new Uint32Array(2); w[0] = 0x9e3779b9 ^ 0; w.join()` (in this form) | 2654435769,0 | -1640531527,0 | yes |
| `function f(x) { if (x) { var q = 3; } return q; } f(0)` | undefined | 0 | yes |
| `let o = { v: 1 }; const keep = o; o = { ...o, w: 2 }; keep.w` (in this form) | undefined | NaN | yes |
| `` f`a${1}b` `` with a tag function | works | TypeError | yes |
| `JSON.stringify({ a: 1, b: undefined })` | `{"a":1}` | `{"a":1,"b":null}` | yes |
| `JSON.stringify({ g: new Date(0) })` | the date | `{}` | yes |
| `o = { a: {} }; o.b?.f()` | undefined | null | not comparable |
| `o = { f() { return this === o; } }; (0, o.f)()` | false | true | yes |
| `x = ["a", "b"]; new Set([...x, "z"]).size` | 3 | 0 | yes |
| `function f(a, b, c) { let t = ""; for (let i = 0; i < arguments.length; i++) t += arguments[i]; return t; } f(1, "a", true)` with typed parameters | 1atrue | trap "illegal cast" | yes |
| `interface O { v?: boolean \| string }`, reading `o.v` where it is missing | undefined | trap "dereferencing a null pointer" | yes |
| `const t: [number, string] = [7, "q"]; g(t)` with `function g(t: any) { return t[0] + "," + t[1]; }` | 7,q | undefined,undefined | yes |
| `enum Color { A, B = 5 }`, reading `Color[5]` | B | throws | yes |

The last five rows came from the npm release thread and were checked on main `6d5c829af`. The IR path gets the first two right as
plain JavaScript. It refuses the typed forms of all five by name, so those need the types first.

Main fixes four cases that 0.71.0 gets wrong: the sum of two `Uint32Array` elements above 2^31, counting up past 2^31, counting
down below -2^31, and `Number("5e")`.

## Implementation Plan

The direct code generation is frozen ([ir-only-development-freeze.md](../method/ir-only-development-freeze.md)), so these are not
fixed one by one there.

- When the IR path becomes the pipeline that the package offers, run this table through the package's `compile`. That closes
  the issue.
- Until then the release notes of the npm package name the frequent ones: spread in `push`, linked objects, `o[k]++`, a string
  stored in an array of numbers, `undefined` in `JSON.stringify`.

## Acceptance criteria

1. Every row answers as Node does through the `compile` of the published package, and a test holds the table.
