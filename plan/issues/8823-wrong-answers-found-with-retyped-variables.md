---
id: 8823
title: "Tracking: 16 wrong answers in plain JavaScript found with GitHub issue 7077 (one row per bug)"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: core-semantics
related: [7414, 8524, 8525]
---

# Wrong answers found with GitHub issue 7077

Found while reviewing #8524 and #8525. Neither causes them: each row was run on
main d80713a39e (2026-12-23) as `input.js` for standalone. Each row is a bug of its
own, so a lane can take one and file it when it starts. A cause is named only where
it was measured.

## With type checks on and off

| # | program | js2 | node |
|---|---|---|---|
| 1 | `const m = new Map(); m.set("b", 1); console.log(m.get("b"));` | empty line | `1` |
| 2 | `console.log(new Set("ab").size);` | `0` | `2` |
| 3 | `/** @type {any} */ let v = 2.5; console.log(v.toFixed(1));` | uncaught Wasm exception | `2.5` |
| 4 | `const a = [true]; let x; x = a[0]; console.log(x == 1);` | module fails validation (`f64.convert`) | `true` |
| 5 | `const a = [true]; let x; x = a[0]; console.log(x.toString());` | module fails validation | `true` |
| 6 | `function h(p = 2) { return p; } console.log(h("one"), h(null));` | `NaN`, `0` | `one null` |
| 7 | `const a = [3, true]; console.log(a[1]);` | `1` | `true` |
| 8 | `const v = "xy"; function f(a, b) { return a + b; } console.log(f(...v));` | `NaN` | `xy` |
| 9 | `const v = "xy"; const { [0]: c } = v; console.log(c);` | `null` | `x` |

Row 1 is about printing, not the map: `m.get("b") === 1` is `true`. The line is empty
for number keys and string values too.

## With type checks off

A result whose local changed type is still `NaN` in the forms that #8524 leaves out.
Each body is `let y = 1; y = "one"; return y;`, and node prints `one`.

| # | form |
|---|---|
| 10 | a getter: `o.v`. A widened slot also needs `++o.v`, `o.v += 2` and `super.v` to read it |
| 11 | a function that is a value: `const o = { f }; o.f()` |
| 12 | an async function: `f().then((v) => console.log(v))` |
| 13 | a private method (`this.#m()`) and a method called by a string (`o["m"]()`) |
| 14 | `toString` and `[Symbol.toPrimitive]` of a class, as in `` `${a}` ``. A string conversion casts a dynamic result to a string (`tryStructToString`), so main also traps for `toString() { return this.v; }` when `v` is a number |

## Two more

| # | bug |
|---|---|
| 15 | The WASI printer writes `[object]` for every dynamic value (last branch of the printer in `src/codegen/expressions/builtins.ts`). So #8524 widens no result there: when this is fixed, remove the `ctx.wasi` line in `strict-eq-stale-type.ts` and its allowance |
| 16 | A user function named `__typeof` takes the place of the compiler's helper: `function __typeof(x) { return x; } function g(x) { return typeof x; } console.log(g(1), g("a"));` in a multi-file compile fails validation |

Tracked elsewhere: a compound store to a computed key (`o[k] += 2`), #7414 row 2.

## Acceptance (per row, when taken)

- A test holds node's answer on standalone and WASI.
- Only programs with the defect change their bytes.
- The row is struck through here with a link to the PR that fixes it.
