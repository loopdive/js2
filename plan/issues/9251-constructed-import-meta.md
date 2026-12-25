---
id: 9251
title: "new import.meta() is refused by the parser"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
goal: ir-full-coverage
area: checker
language_feature: "import.meta"
task_type: feature
---

# #9251: `new import.meta()` is refused by the parser

## Problem

`import.meta` is a MemberExpression (§13.3), so `new import.meta()` and `new import.meta.C()` are valid in a Module.
TypeScript 5.9 takes the `import` after `new` for an `import()` and reports "Expression expected". A program with one of
them was refused.

## Implementation Plan

- New leaf `src/checker/constructed-import-meta.ts`, called by `parseUserSource`, which already repairs parses of user
  sources. Where that error stands at an `import.meta`, the text is parsed again with a name of the same length there,
  and the name's node is replaced by the `import.meta`. Positions and the texts of functions stay.
- The gate of the Script goal still refuses `import.meta` there, constructed or not.
- The refusal by name in `prepared-import-refusals.ts` goes: no parse leaves `new` without a callee there any more.
- The stand-ins of the same length come from `newer-identifier-letters.ts` (#9192), which does the same for letters.
- `ParsedModule` moves to the leaf as `ParsedFile`, so both modules share one declaration.

Acceptance criteria: the file below passes; a source without that error is parsed once, as before.

## Result

`test262/test/language/expressions/import.meta/import-meta-is-an-ordinary-object.js` passes (IR path, standalone,
2026-12-25). Tests: `tests/issue-9251-constructed-import-meta.test.ts`.
