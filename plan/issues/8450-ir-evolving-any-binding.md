---
id: 8450
title: "Prepared IR path: a binding that starts at null takes an untyped value"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: lexical-bindings
goal: ir-full-coverage
sprint: current
related: [7354, 8486]
---

# #8450 — `let t = null; function f(x) { t = x; }`

## Problem (measured on main eb67fb97e8)

This refuses the function or the whole program: "a dynamic value flows into any without a conversion
(BinaryExpression)". The rule lets a dynamic value flow into `any`, but it compared the type with the one object
`getAnyType()` returns. TypeScript gives a binding without an annotation that starts at `null`, `undefined` or nothing
another object, its evolving `any`. In a function's body, where the checker does not follow the assignments, that is
the type of the target.

The pattern is common in ordinary code: a value kept from a callback, the resolving function of a promise, a setter's
last argument. 4 of 18 such programs ran. In the Prepared run of the whole corpus (`ir-all.jsonl`, 2026-12-21) 83 files
name this refusal first.

## Implementation Plan

- `isCheckerAny` (`src/ir/analysis/carrier-expression.ts`) is the one rule for "the checker's `any`": every type
  with that flag but the error type, which stands for a name the checker did not find. The four places in
  `source-dynamic-contracts.ts` and the walk of the provenance that compared with `getAnyType()` ask it.
- A module binding declared so is stored as the dynamic value, and the locals that take it are widened for it. The
  checker narrows a read to the last store it sees (`t = 1; set("7"); return t` is a number to it), and a store in a
  called function may follow that one unseen. main had that fault with a literal store in the called function
  (`function set() { t = "7"; }` printed 8 for 71); the old refusal hid the rest.
- The checker's number or boolean is right where every store in the program has that type (`narrowedReadHolds`), so
  `let t = null; function n() { t = 2; return t; }` still answers a number, which a typed `let` or `const` takes. The
  declaration's own `null` does not count: a read is narrowed after a store or a test, and only a store changes the
  binding from then on. A block function of the same name in the function around the read (Annex B.3.3) gives the
  name another binding there, so no such read holds.

#8486 planned a conversion at `await` and `yield` for the async files with this message. It cured none of them (0 of 21
won), since the expression that carries the value was not the cause.

Quality criterion: one predicate for `any`, no list of shapes, no other place compares with `getAnyType()` on this lane's
contracts.

## Acceptance

Each such program agrees with node or is refused for another named cause. No program that agreed is lost, but for the
two bindings that copy each other below.

## Result

Measured on main 6609241946 with and without the change, 2026-12-22, one job, the whole-assembly harness:

- The 83 files: 0 → 10 pass, none lost. Before, 82 of them did not compile. The other 73 show their next blocker: 43
  call `Function(…)` with dynamic code (the harness helper for resizable buffers), 23 stop where a built-in is called
  that the realm lacks or cannot call (iterator helpers mostly), one has an optional call, and 6 throw because
  `windows`, `chunks` or `ShadowRealm` code is missing. None continues with a wrong value.
- With the async stack below it, 20 of the 21 `for await` and async generator files with this refusal pass.
- 389 ordinary programs against node: 66 and 66, none changed. They hold no such binding.
- 85 programs where a typed store is followed by a dynamic store in a called function and then by a read of each kind
  (result, conditional, local, element, field, argument, closure, generator, compound): 12 → 78 agree with node, the
  other 7 are refused by name.
- 106 programs for the narrowed read, a row for each kind of store (`2`, `p * 2`, `Number(p)`, a call, a conditional,
  ...), each store elsewhere that breaks the type, and Annex B: 31 → 38 agree with node. On main 22 of the others
  print a wrong value, now none does. One is lost: `t = u; u = t`, two such bindings that copy each other, whose result
  a typed `const` takes. A question met again while it is being answered counts as dynamic, so it is refused by name.
- The 130 programs of the two reviews: 50 → 89, none lost.
- 47 programs written for it, also about typed slots beside such a binding (numbers, strings, arrays, captured,
  `const`): 13 → 40 agree with node, none lost. The other 7 are refused for another cause: a write to a `const`,
  `??=`, `arguments` as an object, a captured binding, and a typed `let` or `const` of the script that takes the value.
- The 805 rows of `scripts/prepared-byte-identity.mts` are unchanged.
