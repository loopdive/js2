---
id: 7904
title: "Math call backlog: spread arguments into an ambient Math call; run Math.imul with too many arguments"
status: backlog
created: 2026-12-07
updated: 2026-12-07
priority: low
feasibility: medium
reasoning_effort: high
horizon: s
goal: ir-full-coverage
task_type: implementation
area: ir, testing
related: [7890, 7883, 5126]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-07 #7890 scope decision and its fresh review, moved here by the lead"
---

# Math call backlog after #7883

## 1. Spread arguments into an ambient Math call

`Math.imul(...xs)` does not compile in a native-first environment: the IR refuses a spread argument list before the
claim, and legacy then looks the method up dynamically (`__get_builtin`), which no native-first environment lowers.
`tests/issue-5126-ir-math-imul.test.ts` pins that refusal (#7890).

Yield, measured on main 3208f6d9 (2026-12-06): 1 test262 file, inside `eval`
(`staging/sm/extensions/decompile-for-of.js`: `eval("Math.hypot(...x)")`), and 0 gc-sample programs.

Plan (from #7890): spread enters the same Math arm (`selectorMathCallPlan` in `src/ir/select.ts`,
`lowerAmbientMathCall` in `src/ir/from-ast.ts`) through the IR's existing iterator lowering (§13.3.8.1
ArgumentListEvaluation). It takes the first `arity` values with ToNumber, reads a missing one as `undefined` (NaN), and
evaluates and drops extras. A spread the IR cannot iterate stays a refusal before the claim. Measure first what the IR
iterator path admits for a spread argument list. When it lands, the pinned refusal in issue-5126 becomes a claim test.

Acceptance: spread rows agree with node, including iterator side effects; gc sample A/B identical or stop and report;
prepared bytes identical or explained; acorn M1/M2; node 25; no second Math lowering.

## 2. Run `Math.imul` with too many arguments

Found by #7890's review. `tests/issue-3518-ir-math-switch-retirement.test.ts` asserts that `imul` with too few and too
many arguments is claimed, and `tests/issue-7883-math-wrong-arity.test.ts` runs `Math.imul(3)` against node. No test
runs `imul` with an extra argument; only `Math.cos` exercises the extra-argument path. Add a row to
`tests/issue-7883-math-wrong-arity.test.ts` such as `Math.imul(3, 4, bump())`: the result agrees with node and `bump`
runs once.
