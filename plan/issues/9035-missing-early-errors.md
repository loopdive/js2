---
id: 9035
title: "Syntax errors that the TypeScript parser tolerates or does not know"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: compiler
sprint: current
goal: ir-full-coverage
related: [8894, 8972, 9014]
---

# Missing early errors

18 test262 files of a syntax error compiled without a diagnostic on the IR path (the daily run on main `cbb0964c`,
2026-12-24). The parser reports most of them with a code that the compiler tolerates, as it also reports it for valid
JavaScript (1109, 1435, 1487, 1488).

## Implementation Plan

Each rule goes next to its siblings in `src/compiler/early-errors/` and looks at the tree the parser recovered to:

- `required-syntax.ts`: a binary operator without its right operand (`yield 3 + yield 4`), a property access without an
  object (`/a//.source`), a class field that no semicolon or line terminator ends.
- `legacy-octals.ts` (new; the two octal rules of `node-checks.ts` move there, their code unchanged): an octal escape
  in a template that is not tagged.
- `module-names.ts`: `import defer` of anything but a namespace.

Acceptance: the files pass; no valid program is refused.

## Result

- 16 of the 18 files pass. The other two are JSON modules (#9014).
- No valid program is refused: 16,000 files of test262 that expect no syntax error, and 5,000 files of installed npm
  packages and of this repository. The rules report only test262 files with Unicode 16 and 17 letters, which the parser
  does not know and refuses before.
- Tests: `tests/issue-9035-missing-early-errors.test.ts`.
