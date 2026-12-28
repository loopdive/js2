---
id: 10199
title: "An instance keeps its struct where an operator, a key or a text converts it"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9117, 10050, 10187]
---

# #10199 — An instance keeps its struct where an operator, a key or a text converts it

## Problem

```js
function sc_lt2(x, y) { return x < y; }
```

Octane's EarleyBoyer passes numbers and pairs through the same functions. For the analysis a pair can reach `<`, a key
or `"" + x`, which turn an object into text or a number. Only `+` knew what to do with a struct (#9117), and only where
it calls one known `toString`. Any other conversion made every pair an ordinary object, although none is ever converted.

## Implementation Plan

- **One rule for all conversions.** An operator, a key and a template do the same to an object as `+`: they call its
  `Symbol.toPrimitive`, `valueOf` or `toString`. `Conversions.addAddends` becomes `addOperands` and takes all of them.
- **How a struct is converted** (`src/ir/program/sealed-method-holder.ts`): the general conversion looks its methods up from
  the prototype that the struct holds, with the struct as `this`. `convertsByPrototype` (`sealed-conversions.ts`) says for
  which instances that is right: no conversion method of its own, no `Symbol.toPrimitive` anywhere, and no built-in one that
  reads the instance. The direct call of `+` stays where it was possible.
- **Reasons that were none.** The text of an array converts its elements, and takes nothing out of them.
  `Function.prototype.toString` gives nothing of a function away. A thrown object only reaches code outside the file if that
  code can hand something back. `instanceof` with a built-in class compares prototypes.
- **Calls that structs and other values reach** (`o.toString()`): a built-in method is told by the read of its name, which
  is another one for a struct. Such a call stands twice, once for each, if its arguments are names or literals.
- **Quality:** no second conversion beside the general one; no cost where no struct is converted (the general code only
  gets the test if `convertsStructs`).

## Acceptance criteria

- `tests/issue-10199-operators-on-instances.test.ts`: the same answers as the engine, with a struct where the plan says so and
  without one elsewhere.
- EarleyBoyer uses structs for `sc_Pair` and gets faster.

## Result

EarleyBoyer on the unchanged source, `benchmarks/octane/run.mjs`, 2026-12-27, one machine, best run of five: 23 ms before,
6.0 ms after. The module gets smaller, 369,331 to 331,890 bytes.

With the whole stack on the main of that evening: 5.5 ms, 324,391 bytes; Node 25.9 needs 2.5 ms.

**Acorn, found by the speed guard** (`check:speed`, 2026-12-27): 43.6 ms instead of 21.2. More of its small kinds of objects have
a layout now, 992 accesses beside 2,994 on general objects, so the rule of #9445 (`areWorthStructs`, at most four times as
many) took them for worth it, and the bodies for direct calls have none of the caches of the general objects. The rule asks for at
most twice as many now: Acorn is back at 23.4 ms against 22.6. The Octane programs have at most 0.14 times as many (Box2D).

**The merge queue** (2026-12-28): `{ function f() { return 1; } } return f();` gave undefined. The checker finds no declaration
for `f` outside of the block, and the analysis (#9115) took it for a name that nothing declares, whose read throws: the
function around it returned nothing. That did no harm until calls of plain names became direct (#9609). `Names.undeclared` says
"unknown" for such a name now, by the same list of functions that `created` (#10165) goes by.
