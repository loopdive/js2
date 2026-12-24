---
id: 8987
title: "Node's util and assert: the bindings they need, and the internal slots only the compiler can name"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: node-library
goal: node-compatibility
related: [8549, 8802, 8976]
---

# #8987 — What Node's `util` and `assert` need underneath

## Problem

After `path` (#8802), `util` and `assert` are the next modules of Node's own `lib/`. js2's part of Node
(`scripts/node-lib/runtime/`) lacks for them:

- the binding `trace_events`, and an answer for `process.stderr`;
- `internal/url` and `internal/errors/error_source`, which pull in seven bindings, the source maps and `fs`, for one
  question each (`isURL`, the source line of an error);
- `internal/util/comparisons`, which both load at the first use only, so the program did not hold it;
- the checks of internal slots that no JavaScript can make: whether a value is a proxy, a promise, a `Map` or `Set`
  iterator, a generator, an `arguments` object, and what a proxy or a promise holds. `util.inspect` asks
  `getProxyDetails` for every object it prints.

## Implementation Plan

Measured with a program that prints through `util.inspect`, `format` and `isDeepStrictEqual`, and one that catches the
error of `assert.strictEqual`, main `be2e654e7` with #8927, #8976 and three other open branches.

1. **Compiler, one new pair of private functions**, in the shape of the Test262 host's `__js2wasm_detach_array_buffer`:
   `__js2wasm_has_slot(value, "<slot>")` and `__js2wasm_slot(value, "<slot>")`.
   - `src/ir/program/dynamic-internal-slots.ts` (new): two tables, slot name to the arm of a value of each kind, over
     the realm's brands (`REALM_BRAND`) and the existing proxy and promise contracts. No new runtime body.
   - `src/ir/functions/private-entries.ts` (new): the lowering of all private functions, by one table; the detach entry
     moves there from `function-object-lowering.ts`.
   - The "answers `undefined`" arm, which two modules had of their own, becomes one next to `constant`.
2. **js2's part of Node**: the bindings; `runtime/lib/`, js2's own file in the place of one of `lib/`, run and declared
   like a binding; the modules that a public one loads at its first use.

Acceptance: both programs print in Node what Node's own modules print; the slots are right on the Prepared path, also in
a program without promises or proxies; a program that binds the two names itself keeps them; 805 byte-identity programs
unchanged. Quality: no second copy of a brand test, no growth of `function-object-lowering.ts`.

## Result

With #8976, #9009, #9011, #9020 and #9029 the whole programs compile (`util` in 343 s, `assert` in 425 s) and print
what Node prints for the two acceptance programs (2026-12-24, main `5d460360d` with those changes).

## Not covered

- `previewEntries`: the entries left in a `Map` or `Set` iterator, for printing one. It ends with "js2 does not provide".
- `isAsyncFunction` and `isGeneratorFunction` ask the prototype of the function, so `Object.setPrototypeOf` misleads
  them; V8 asks the kind of the function. `isModuleNamespaceObject` asks the shape: a frozen object without a prototype
  and with the fixed tag "Module" passes for one.
- `assert.ok(false)` without a message says "false == true" where Node quotes the expression: a js2 program does not
  hold its text.
- The two acceptance programs run by hand, against a checkout of Node; the committed tests have none.
