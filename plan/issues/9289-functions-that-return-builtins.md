---
id: 9289
title: "Prepared path: a JavaScript function that returns a built-in does not compile"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 8141, 9279]
---

# #9289 — `function f() { return Array; }`

## Problem

Two messages refused such a declaration, and with it the program:

- "callable annotation in f requires one non-constructing call signature" for a constructor (`Array`, `BigInt`) and for a
  function whose parameters are unions (`encodeURI`). The producer read the built-in's TypeScript signature as the
  contract of a callable of the program.
- "function f returns Math, which has no Prepared result contract" for `Math` and `JSON`, for which the propagation of
  types has no answer.

## Implementation Plan

- `checkerInferredCallableResult` (`src/ir/prepared-program/program-source-signatures.ts`) has no contract for a function
  that a declaration file declares: it is an object of the realm.
- `propagatedResult` (`src/ir/dynamic/source-dynamic-contracts.ts`) answers the dynamic value for an object no
  propagated type covers, on the native lane. The other lanes refuse it as before.

## Acceptance criteria

- The declarations compile and answer as in Node. The bytes of the 805 comparison programs stay the same.

## Result

- `tests/issue-9289-returned-builtins.test.ts`, eleven uses.
