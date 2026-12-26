---
id: 7758
title: "Main-red: o2 ProgramObjects fields (#7761, #7762); 3518 native-getter fixtures red since #7382/#7519"
status: ready
created: 2026-12-05
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [3518, 7382, 7519, 7693, 7715, 7749, 7707]
---

# Main-red on 1a5c3c3f

## 1. issue-7354-o2 "answers no objects, and objects" (fixed here, test-only)

`ProgramObjects` gained `regexpUnbuiltMatchParts` (#7761, 9c8134d1, `git log -S`) and `mayHoldStringObjects`
(#7762, 1a5c3c3f). The two shape rows list every field; both new answers are `false` for these programs.
Result: the o2 file passes 14/14 on 1a5c3c3f.

## 2. 3518 native-getter fixtures (not fixed: needs an owner decision)

Red on main (1a5c3c3f, also 47053a91):

- `tests/issue-3518-native-getter-results.test.ts`, 15/21;
- `tests/issue-3518-native-getter-resource-join.test.ts`, 7 rows (plus setup stages).

Two causes, by first-parent bisect from the file's birth (#6205, 45ce4a8e2):

| Rows | First bad | Error |
|---|---|---|
| "preserves the returned capturing callable" ×2 | #7382 (424fcd9e, 7354-f1b: a function value's `name` is a native string) | `WasmGcEmitter: string.const runtime is unavailable` |
| the Boolean getter rows (boxing, boxer refusals, forged provenance) | #7519 (67f7a145, 7354-l0c) | `a dynamic value flows into boolean without a conversion (ReturnStatement)` |

- **Callable group.** `getterResultRuntime` (`tests/helpers/native-getter-result-fixture.ts`) calls
  `fillActualGetterUnits(f)` without the program's native string values, so the returned function object's `name`
  has no `string.const` runtime. `fillActualGetterUnits` already takes `strings` (the resource-join fixture passes
  them); the result fixture would need the same reservation path.
- **Boolean group.** Since #7519, `object.value` on a literal with a getter is a dynamic read, and its flow into
  `run`'s inferred `boolean` result is the D1 refusal by name (`refuseImplicitDynamicFlows`). That is #7519's
  intended behaviour reaching a hand-built fixture. Neither `run(): any` nor `return Boolean(object.value)` keeps
  the fixtures' premise: the first gives "source Boolean return boundary requires actual canonical Boolean boxing",
  and the second drops the typed getter-result use the proofs inspect (`objectResults.uses` empty).

The fixtures prove the native getter-result ABI on a typed getter read that the source no longer produces. Choosing
a new premise is a #3518 design call, not test drift.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-12-05. The open points above are unchanged.
