---
id: 9031
title: "Prepared path: a private name in the computed key of a class element"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8159, 8356, 8385]
---

# #9031 — A private name in a computed class key

## Problem

`class C { #f; [o.#f] = 1; }` is refused at select ("a private name in a computed key"), whichever class declares the
name. Four ES2022 test262 files are open for it (CI run of `cbb0964c`, 2026-12-24), and a class nested in a method
cannot name its elements by the outer class's private fields.

## Implementation Plan

A private name is read from its class's record (`class-record.ts`). An outer class's record is already bound where the
inner class is evaluated. The class's own record exists before its elements are evaluated (§15.7.14 step 14 precedes
step 25), but no scope binds it. `defineClass` gets a scope for the keys that binds it (`recordScope`), and
`keyRefusal` loses the refusal.

Acceptance: the forms agree with node; no test262 file is lost; programs without these forms keep their bytes.
One rule binds a class record, for elements and keys alike.

## Result

Measured on 2026-12-24, IR path, standalone, on the branch of #8994:

- The four files pass. Of 140 class test262 files (130 of them passed before), none is lost.
- `tests/issue-9031-private-names-in-computed-keys.test.ts` compares eleven forms with node: outer and own names, methods,
  accessors, `#x in o`, and a class evaluated twice.
- `tests/issue-8385-ir-private-methods.test.ts` no longer expects the refusal.
