---
id: 7863
title: "Fold the hand-spelled outermost-parenthesis loops onto outermostParenthesized"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: low
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
goal: ir-full-coverage
assignee: ttraenkler/L7711
---

# Fold the hand-spelled outermost-parenthesis loops onto `outermostParenthesized`

Found by RV's review of #7840 (PR #7905, 2026-12-06), a child of #7838 (Prepared classes as values). That PR removed
its own private copy of the loop and reuses `outermostParenthesized` (`src/shared/binding-writes.ts:100`). The
pre-existing copies were left for this issue (project-lead decision, 2026-12-06).

## Problem

The walk "from an expression up through every enclosing `ParenthesizedExpression`" is spelled by hand in 10 places,
next to the shared helper. Found on 2026-12-06 with
`grep -rn -E 'while \(ts\.isParenthesizedExpression\([a-z]+\.parent\)\)' src`:

| File | Line | Layer |
|---|---|---|
| `src/ir/select.ts` | 9327 | IR |
| `src/ir/literal-dynamic-code.ts` | 256 | IR |
| `src/ir/select-planned-closure-operands.ts` | 575 | IR |
| `src/frontend/builtins/prepare-ordinary-object-access.ts` | 40 | frontend |
| `src/codegen/expressions/logical-ops.ts` | 37 | codegen |
| `src/codegen/class-heritage-check.ts` | 291 | codegen |
| `src/codegen/declarations/module-global-vec-alias.ts` | 171, 236 | codegen |
| `src/codegen/declarations/dynamic-with-shape.ts` | 176 | codegen |
| `src/codegen/closures/proxy-trap-closure-return.ts` | 44 | codegen |

RV's review of docs PR #7765 (2026-12-06) found 8 more with a wider grep,
`while ((… && )?ts.isParenthesizedExpression(<name>.parent))`, on main `e4855be1`. Seven of them guard `parent` for a
parentless node (`parent !== undefined &&` or `parent &&`); `outermostParenthesized` does not:

| File | Line | Layer | Guard |
|---|---|---|---|
| `src/ir/with-environment.ts` | 228 | IR | none |
| `src/ir/analysis/i32-slots.ts` | 133 | IR | `!== undefined` |
| `src/ir/fnctor-method-edges.ts` | 646 | IR | `!== undefined` |
| `src/shared/ambient-intrinsics.ts` | 419 | shared | `&&` |
| `src/shared/named-evaluation.ts` | 147 | shared | `!== undefined` |
| `src/codegen/literals.ts` | 5210 | codegen | `&&` |
| `src/codegen/property-access-dispatch.ts` | 2746 | codegen | `&&` |
| `src/codegen/expressions/reflect-construct-newtarget.ts` | 1141 | codegen | `!== undefined` |

## Implementation Plan

- **The guard (decided here):** the helper gains it: `while (node.parent !== undefined &&
  ts.isParenthesizedExpression(node.parent))`. Without it a parentless node makes `isParenthesizedExpression` read
  `kind` of `undefined` and throw, so the guard changes no result for any node the helper accepts today. All 18 sites
  can then fold; none keeps its own shape for the guard alone.
- **Module:** no new module. Each site imports `outermostParenthesized` from `src/shared/binding-writes.ts`, which
  every layer may import, and its loop is deleted. A site whose loop walks a variable that is not an expression (for
  example a `ts.Node`), or that does more than climb (it reads `parent` inside the loop), keeps its own shape. Record
  each such site in this file with its reason, instead of widening the helper's signature.
- **Reuses:** `outermostParenthesized`. **Removes:** up to 18 copies of one loop.
- **gc output:** a pure refactor, so the gc output must stay byte-identical. Check it with a gc A/B on the sample
  corpus, plus `check:prepared-bytes`.
- **Acceptance:**
  - neither grep above finds a hand-spelled copy, except the sites recorded with a reason;
  - typecheck, lint and the chained ratchet gates pass;
  - the gc A/B is IDENTICAL and prepared-bytes shows no difference;
  - the code-quality criterion: no new helper, no widened signature, and one import per site.
