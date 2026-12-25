---
id: 9019
title: "IR: an option to rely on declared types, but not on values the source marks as unsure"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: type-annotations
es_edition: multi
goal: ir-full-coverage
related: [9018, 8930, 8886]
assignee: "ttraenkler/claude-number-types"
origin: "Project lead, 2026-12-24: allow an opt-in mode to trust TypeScript, but not the unsound part; then, on the measured trade-off: trust fields and methods too"
---

# #9019 — `trustTypes`

Since #9018 a declared type is a hint. That is right for every program and costs the ones whose types hold: a field, a
method or a `string` or `boolean` parameter has no proof of its own, so its value is dynamic.

With `trustTypes: true` the compiler believes a declared `number` or `boolean` of a field, a method and its parameters,
and a `string` or `boolean` parameter or result of a plain function. The option is off by default.

## What is not believed

A value the source marks as unsure stays dynamic, also after it went through variables, calls and fields:

- `any`, an assertion (`as`, `!`), a user-written type guard, or a narrowing that a later write may outdate
- an element read (`a[i]` may be missing), a destructured value, an optional field or parameter
- `JSON.parse`, an object a library makes, an object from a JavaScript file
- a field that any object of the program stores something else in. Fields are compared by name
- fields and methods are not trusted at all in a program with an error in a TypeScript file or a comment that silences
  one, with a use of `Object` that may store or hand out a prototype (`Object.assign`, `Object.create`, `Object` as a
  value), with `prototype`, `constructor`, `Proxy`, `Reflect` or `eval`, with an access under a computed name that stores,
  calls or may answer a function, or with an unsure object in a spread
- the parameters and `this` of a method that is read without a call, by name or in a pattern, or that
  `Object.values` or `Object.entries` may hand out

For the `string` and `boolean` annotations of plain functions the rule is stricter: the source shows the type of every
value itself (a literal, a comparison, `+` of strings, a trusted parameter or call). No known program goes wrong there.

## What can go wrong

TypeScript accepts programs without any of these marks where a type is wrong. With the option such a value is converted
(`undefined` becomes `NaN` or `false`), so the answer differs from JavaScript's and nothing reports it. It is never a
wrong memory access. Known, found by a review:

- a field read before its constructor stores it: through a method the base constructor calls, an earlier initializer, a
  static initializer, a property added to a function later
- an object of a wider type: `{}` stored for `{ x: number }`, a method that overrides one with a wider parameter, an
  object spread that brings another `x`, a guard `this is …`
- `declare x: number` without a value, an interface merged with a class
- `this` of a method that a spread property copies

The project lead chose this over an option without such cases (2026-12-24). `docs/faq.md` lists them for users.

## Implementation Plan

- `src/ir/soundness/program-stores.ts`: every store and call by property name. `program-calls.ts`: what the calls pass;
  for functions it asks `calls-in-sight.ts`. `sound-values.ts` and `sound-members.ts`: the proof, a least fixpoint of
  "may lie" questions (`analysis/least-fixpoint.ts`). `trusted-members.ts`: the reads to convert.
- `src/ir/functions/trusted-annotations.ts`, beside `number-parameters.ts`: the annotations of plain functions to keep.
- It works on the source, like #9018: a believed read is written `+x` or `!!x`. No change to the IR, and none without the
  option.
- No conversion of strings: `String(x)` made modules up to five times larger. No conversion of variables and parameters of
  plain functions: `+x` hid loop counters from the range analysis and made the B-tree 11 times slower.
- Quality: one question per module, no second fixpoint, list of numeric operators, of writes or of function calls.

## Result

Node on a noisy VM, best of 60, `wasm-opt -O3`, standalone, 2026-12-24:

| program | without the option | with it |
| --- | --- | --- |
| number fields of a class | 0.30 ms, 37,987 bytes | 0.33 ms, 21,117 bytes |
| a method with number parameters | 1.57 ms, 39,479 bytes | 1.45 ms, 20,942 bytes |
| vectors with methods | 130 ms, 40,988 bytes | 120 ms, 23,088 bytes |
| linked list | 51 ms, 38,651 bytes | 49 ms, 21,229 bytes |
| random numbers from a method | 15.2 ms, 38,851 bytes | 16.4 ms, 21,320 bytes |
| matrix class | 14.7 ms, 55,682 bytes | 13.6 ms, 54,397 bytes |

Measured again on 2026-12-24, 23:58 UTC, with #9065 merged. That change proves strings inside one file without the
option and took most of the speed gain: 0.91x to 1.16x over seven programs on both backends is within the noise.

A small program can grow: `let n = o.v; n = a[0]` goes from 33,572 to 55,785 bytes, because the variable then starts as a
number and becomes a dynamic value.

Fields still hold dynamic values, so number code on objects stays far behind V8. Fields and arrays with typed storage are
not part of this issue; neither are exported functions, closures and strings of fields.

A read that is known to be a number gives the variable it starts an f64 slot, so this rests on #9109: before it, a later
store of an element or of a loop's value was refused, in plain JavaScript too.

One program stops compiling with the option: a trusted `boolean` parameter used as the position of a string method
(`"abc".charAt(b as any)`). The path refuses `"abc".charAt(1 < 2)` without the option too.

`tests/issue-9019-trust-types.test.ts` compares with Node on both backends, and pins what the option gets wrong. The
option exists where the Prepared path is called (`trustTypes` of `compileMulti` and of the benchmark builder); the
command line does not offer that path yet.
