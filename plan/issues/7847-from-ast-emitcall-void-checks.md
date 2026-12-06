---
id: 7847
title: "from-ast: fold the #4502 non-void call checks into the typed emitCall overload"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: low
horizon: s
sprint: current
goal: ir-full-coverage
task_type: refactor
area: ir
related: [7839, 4502]
---

# from-ast: fold the #4502 non-void call checks into the typed emitCall overload

#7839 gave `IrFunctionBuilder.emitCall` (`src/ir/builder.ts`) an overload: a call with a non-null result type answers
`IrValueId`, so a caller needs no void check. `src/ir/from-ast.ts` still carries 49 copies of the pre-overload check
(main, 2026-12-06):

```ts
const v = cx.builder.emitCall(ref, args, type);
// invariant (producer-promise): a compiler-support/runtime helper declared non-void returned no SSA value — #4502.
if (v === null) throw new Error(`ir/from-ast: … returned void in ${cx.funcName}`);
```

Each is now unreachable by type: the overload never answers `null` for a non-null result type.

## Implementation Plan

- `src/ir/from-ast.ts` only: delete each check whose `emitCall` passes a non-null result type. Keep any site whose
  result type can be `null` at that call; the compiler then flags the check as needed.
- Reuses the overload; removes about 100 lines of duplicated invariant code. No behaviour or output change.
- Acceptance — correctness: `npm run -s typecheck`; `scripts/prepared-byte-identity.mts` and the gc
  `byte-diff-corpus.mts --corpus sample` A/B identical (the deleted branches never ran).
- Acceptance — code quality: `grep -c "returned no SSA value — #4502" src/ir/from-ast.ts` is 0, or names only sites
  whose result type is nullable; from-ast.ts shrinks.
