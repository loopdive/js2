---
id: 9270
title: "IR: exported functions with string, object, optional or default parameters are compiled as their JavaScript"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: type-annotations
es_edition: multi
goal: ir-full-coverage
related: [9018, 9065, 9041]
assignee: "ttraenkler/claude-number-types"
origin: "Follow-up of #9018: a wrong TypeScript type behaves like JavaScript, also in the functions a module exports"
---

# #9270 — `export function f(s: string)` is refused, although its JavaScript compiles

## Problem

#9018 takes the types out of a TypeScript program, but an exported function kept them unless all were `number`,
`boolean` or `void`. Measured on 2026-12-25 on main (9018 merged) and on the main before it, both backends: of 16
exported functions with a string, object, array, class, optional, default, rest, generic, union, bigint or callback
parameter or a string result, every one with such a parameter is refused at compile time, with right and with wrong
values: "function declaration 'f' read as a value has a typed parameter", "unsupported type in Phase 1". The same
functions compile when their annotations are deleted.

## Implementation Plan

- `src/checker/host-functions.ts`: every exported function loses its types. The list of functions that keep them goes,
  and in `type-hints.ts` the rules that only served it (kept annotations, kept module-level type declarations).
- A function of numbers and Booleans still gets its typed entry for the host, now also when it comes from another module by
  name, by `import` and `export`, or by `export *`, when it is the default export, and when it has two names. So no
  function that a host can call today becomes a function value.
- `src/ir/functions/calls-in-sight.ts` (#9065): an exported function is closed when no export of the entry stands for
  it, and no module object (`import * as m`). That replaces "is declared in another module than the entry". Names that
  modules only pass on (`export { f }`, `export default f`, `export *`) no longer count as uses.
- `src/ir/functions/number-parameters.ts` knows already which functions only answer numbers, across modules, and now says
  so. With both, functions behind an entry stay as fast as with trusted types.
- `src/frontend/function-export-signature.ts`: a number with a default value is no number for the host. The module
  asked for an f64 there while the function had no such type: `export function f(x = 3)` was refused in JavaScript too.

Acceptance: such programs answer what Node answers on both backends; the modules of functions of numbers keep their
bytes. Quality: one rule for all exported functions, fewer special cases in `type-hints.ts`.

## Result

`tests/issue-9270-exported-hints.test.ts`: 16 kinds of parameters, with right and wrong values, on both backends.
`fib` exported in five ways through one or two modules: 90 bytes standalone and 124 linear (82 and 116 before).

A review with fresh context found two regressions of the first version, exports of types only and slower functions behind
two modules, and also clashes with generated names, string export names and unused type parameters. All have tests now.

Not covered, and refused at compile time as before, in plain JavaScript as well:

- A function without an entry for the host that comes from another module (`export { parse } from './parser'`).
- An exported async function on linear memory, or without parameters.
- Enums (#9018).

A host cannot call an exported function with a string or an object: the module exports it as a function value (#7829), as
it does for JavaScript.

Another module of the program that imports a function of numbers from the entry module (an import cycle) gets the entry
for the host. A wrong argument there is refused, and a wrong result is converted to the declared type.

A function of numbers stays dynamic inside, and so gets bigger, where its module is also exported as an object
(`export * as m`, or `import * as m` anywhere) or where it is another module's `export default function` without a name. Linear modules also
grow (87 to 1,202 bytes in a small one) where a function from another module takes a Boolean: the proof knows numbers and
strings.
