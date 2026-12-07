---
id: 7890
title: "Spread arguments into an ambient Math call compile natively; issue-5126 re-baselined"
status: ready
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
task_type: bug
area: ir
parent: 7882
related: [7883, 7882, 6708, 1472, 5126]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-06 #7883 split, by the lead: the spread form of the native-first Math gap"
---

# Spread arguments into an ambient Math call compile natively

## Problem

`Math.imul(...([3, 4] as [number, number]))` and any other spread into a `Math` call do not compile in a native-first
environment. That covers the JS target since #6708, and standalone. The IR refuses spread arguments before claiming
the call (`selectorMathCallPlan` callers require `!ts.isSpreadElement`). Legacy then looks the method up dynamically
(`__get_builtin`), and every native-first environment refuses that.

On main `dc853e88`, `tests/issue-5126-ir-math-imul.test.ts` "rejects spread arguments before claim" fails this way.
Since #7883 that file's wrong-arity row is red too, because #7883 claims wrong-arity calls. #7883 does not touch the
file.

## Implementation Plan

- **Where:** the IR's Math arm, which #7883 unified as `lowerAmbientMathCall` (`src/ir/from-ast.ts`) and
  `selectorMathCallPlan` (`src/ir/select.ts`).
- **Spread:** a spread argument runs the iterator protocol (§13.3.8.1 ArgumentListEvaluation). Plan it after the
  closure and iterator lowering the IR already has. Measure first what the existing IR iterator path admits for a
  spread argument list. Then take the call's first `arity` values with ToNumber, read a missing one as `undefined`
  (NaN), and drop extra values. A spread the IR cannot iterate stays a refusal before the claim.
- **issue-5126:** re-baseline it. Drop the wrong-arity row, as #7883 did for its siblings; #7883's
  `tests/issue-3518-ir-math-switch-retirement.test.ts` already asserts `imul` claimed with too few and too many
  arguments. Turn the spread row into a claim test, or keep it as a refusal for spreads the IR cannot iterate.

**Measure before claiming:** count the test262 files (Prepared, ES5 and the whole corpus) and gc-sample programs with
a spread into a Math call, on current main.

**Acceptance — correctness:**
- spread rows agree with node, including iterator side effects;
- `tests/issue-5126-ir-math-imul.test.ts` passes;
- gc sample A/B IDENTICAL, or stop and report;
- `scripts/prepared-byte-identity.mts` identical or explained;
- acorn M1 and M2: 865 checks, 0 abort bodies;
- Node 25.9.0.

**Acceptance — code quality:** spread enters through the same Math arm, and no second lowering is added.
