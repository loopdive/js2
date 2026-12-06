---
id: 7847
title: "from-ast: fold the #4502 non-void call checks into the typed emitCall overload"
status: in-progress
assignee: "ttraenkler/T-main-red"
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

## Result (2026-12-06, on main `537776fa`)

The checks were found with the type checker, not by reading. A one-off script, not committed, visited each
`if (<id> === null)` whose text carries the #4502 marker and asked the checker for `<id>`'s type at the condition. It
deleted the check when that type cannot be `null`.

- **Deleted: 35** (`src/ir/from-ast.ts` −106 lines). Most are `emitCall` results with a non-null type. A few sit on
  other builder calls whose declared result already excludes `null`; those were just as dead.
- **Kept, nullable: 6** `#4502` null checks, whose tested value's type includes `null`:
  - two `IrBinop | null`;
  - two `emitClassCall` getter results;
  - one `number | null`;
  - one `IrValueId | null`.
- **What the marker text still names.** `grep -c "returned no SSA value"` is 9, none of them a non-null `emitCall`
  check:
  - the two getter checks above;
  - three loop conditions testing `null || undefined` on a closure-assigned variable;
  - `emitExternCall` and `emitClassCall` guarded on a nullable `resultType`;
  - a closure call's primitive result;
  - the Date.now proof-divergence throw. That one is not a void check; its comment is mislabelled. It is left for a
    comment pass, because this issue only removes dead code.
- typecheck, lint and prettier: clean.
