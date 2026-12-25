---
id: 9159
title: "Prepared path: a program that only formats numbers in another radix compiles again"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7682, 7350, 8994]
---

# #9159 — toString(radix) as the only number formatting of a program

## Problem

```js
function f() { return new Number(255).toString(16); }
f();
```

Since PR 8393 (merged 2026-12-24 22:16 UTC) this stops the compiler: "native number format requirements: missing or
duplicate formatter provider". `tests/issue-7350-b3e-number-radix.test.ts` has four such rows. A pull request that does not change that file
does not run it, so the queue stayed green.

The radix body and ToString are two entries of one native formatter. The runtime manifest asked for the formatter only
where a function calls ToString. Programs used to keep such a call even where nothing reached it. The new inlining
folds it away, so a call of the radix body can be the only one left.

## Implementation Plan

- `programRuntimeCallables` (`src/ir/program/formatter-support.ts`) answers which runtime callable a call needs: the one
  it names, or ToString for the radix body. The two walks that collect callables, `prepareIrProgramRuntimeCallables` for the ABI
  and `prepareWholeProgramRuntimeManifest` for the providers, ask it in place of `irRuntimeCallableDeclaration`.
- The feature's name becomes `NUMBER_TO_STRING_RUNTIME_FEATURE`; six copies of the literal go.

Acceptance criteria: the rows of #7350 pass; no further walk over the program and no second rule for the formatter's
entries; programs that compiled before are byte-identical.

## Result

- The rows of `tests/issue-7350-b3e-number-radix.test.ts` about a constant radix pass again.
- 805 programs of `scripts/prepared-byte-identity.mts`: byte-identical to main 1684a0b17.
