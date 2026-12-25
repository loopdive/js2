---
id: 7680
title: "Prepared path: implicit arguments.length in function expressions and literal reads"
status: done
completed: 2026-12-25
created: 2026-11-30
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7664]
---

# Implicit arguments length on Prepared standalone

A function expression that reads its implicit `arguments.length` needs the
actual argument count from its own invocation. Literal bracket access has the
same meaning as dot access. A bare `var arguments` redeclares the existing
binding, while an initializer can replace it.

## Plan

Use the same lexical owner and property check in selection and lowering.
Reuse the existing argc protocol after operand evaluation and snapshot the
count at function-expression entry. Leave operations that can observe the
whole object, modify its length or replace the binding with their existing
guards. Preserve initializer effects and keep parameter and bare var
redeclarations on one binding.

## Verification

Five of the same nine original ES5 Test262 cases pass at runtime, up from
three. Both gains use the original harness and their required sloppy variant
in verified standalone IR/WasmGC. Four cases still stop at the unresolved
`THE_ANSWER` identifier in module initialization. All 42 prepared arguments
tests and 67 neighboring binding and hoisting tests pass.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7651 (`cdd6699850`, 2026-11-30); covered by `tests/issue-7562-prepared-arguments.test.ts`.
