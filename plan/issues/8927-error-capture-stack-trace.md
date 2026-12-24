---
id: 8927
title: "Prepared IR path: Error.captureStackTrace and Error.stackTraceLimit answer as V8's do"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: errors
goal: node-compatibility
sprint: current
parent: 8802
loc-budget-allow:
  # 2026-12-24: +3, one selector with its import and its note; the catalog is the one list of selectors.
  - src/runtime/contracts/native-realm-catalog.ts
related: [8686, 8804, 8827]
---

# #8927 — `Error.captureStackTrace`

## Problem

```js
primordials.ErrorCaptureStackTrace = Error.captureStackTrace;          // refused
if (Error.captureStackTrace) Error.captureStackTrace(this, Failure);   // refused
```

V8 gives the Error constructor `captureStackTrace` and `stackTraceLimit`; the specification does not. The realm holds
both only where a program lists the constructor's own keys ([#8804](8804-prepared-own-keys-of-errors-and-iterators.md)),
and the function then cannot be called. Node's `primordials` and `internal/errors` read both at start-up, and many npm
packages have the second line.

## Implementation Plan

1. `src/runtime/contracts/realm-error-stack.ts`: as `Error.prototype` gets `stack` where the realm holds the accessor's
   functions (#8686), `Error` gets the two properties where it holds `%Error.captureStackTrace%`. The rows exist already
   (`realm-unlisted-members.ts`).
2. `src/ir/program/native-realm-requirements.ts`: the realm holds that function where the program names one of the keys.
3. `src/ir/program/dynamic-member-access.ts`: such a read off the constructor is no refusal. `prepareStackTrace` stays one.
4. `src/ir/program/dynamic-error-stack.ts`: the algorithm. The realm records no frames, so the text is the header line,
   as for `stack` (#8686). It becomes a hidden data property, as the error-captureStackTrace proposal has it.
5. `src/ir/program/prototype-ignoring-setter.ts`: its CreateDataProperty step becomes a function that both use.

Acceptance: the same answers as Node but for frames; programs that name neither key keep their bytes; no test262 file lost.
Quality: no second source of the two properties, no copy of the property definition.

## Result

`Error.captureStackTrace` works called, held, destructured and through a value; `Error.stackTraceLimit` is an ordinary
property. The header line now converts a `name` or `message` that is no string, for `stack` of an error too: before,
`e.message = 5; e.stack` stopped the program.

A program that lists the keys of an iterator's prototype failed to compile on main ("unsupported prototype role"; two rows
of #8804's test): its realm held %GeneratorFunction% through `constructor`, but not %Function%, whose [[Prototype]] link
that needs. `reachCompleteRows` now holds a listed constructor's [[Prototype]] too.

Checks (2026-12-24, base ef4490b73): 805 byte-identity rows equal; 150 test262 files on the Prepared path, chosen for
`stack`, Error and the own keys of built-ins, same verdict on both trees (105 pass); 121 review programs compared with Node.

Known differences from V8, all from forming the text at the call instead of at the first read:

- no frames, so `Error.prepareStackTrace` set by a program is not called (as for `new Error().stack`, #8686), and
  `Error.stackTraceLimit` changes nothing;
- a later change of `name` or `message` does not show in a text already captured;
- what a getter of `name` or `message` throws leaves the call, where V8 drops it.
