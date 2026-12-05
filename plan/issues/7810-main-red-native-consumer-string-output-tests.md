---
id: 7810
title: "Main red: native invocation consumer replay, string output requirements and resources tests"
status: in-progress
assignee: claude/T-main-red2
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir, tests
goal: ir-full-coverage
sprint: current
related: [3518, 7354, 7363, 7666, 7378, 7502, 7519, 7528, 7619]
---

# #7810 — Main red: three #3518 test files

Three test files fail on main `1a5c3c3f` and block every push whose pre-push hook runs them (PR #7777).

## Measurements (main `1a5c3c3f`, 2026-12-05, one file per vitest run)

| file | failing rows | first bad merge (`git bisect --first-parent`) |
| --- | --- | --- |
| `issue-3518-native-invocation-consumer` | 1 (`replays actual call/apply source in a fresh process without the frontend`) | #7502 `7d12a03f`, then also #7619 `4726d385` |
| `issue-3518-native-string-output-requirements` | 8 `authenticates unchanged family …` | #7519 `67f7a145` |
| same file | 1 `keeps genuine no-output startup programs …` | #7528 `a5a3ff92` |
| `issue-3518-native-string-output-resources` | 9 (prerequisite content, 8 `rejects actual … mutation`) | #7378 `95446a21` |

## Root causes

1. **Invocation replay, #7502.** `src/ir/program-physical-plan.ts` (consumer side) imported `runsAtStartup` from
   `src/ir/module-init-plan.ts`, which imports `ts-api` and the checker, so the frontend-free replay loaded the
   frontend. A real regression.
2. **Invocation replay, #7619 (#7666).** `program-f64-leaves.ts` → `math-runtime-providers.ts` →
   `codegen/math-helpers.ts` → `stdlib-selfhost.ts` → `frontend/builtins/build-ir.ts` (TypeScript parser, from-ast).
   `f64LeafBody` lowers the Math library's source text when the consumer fills the leaf, so the consumer needs the
   frontend by design, not only by an import. Landed while the row was already red from #7502, so nothing reported
   it. With that one edge stubbed, the replay passes with zero frontend modules.
3. **Requirements family census, #7519 (L0c).** Intended: on the Prepared lane every parameter or `var` a nested
   function shares gets one cell at entry (`capturedBindings`). `delay`'s `ms` and `value` now have cells: one
   `refcell.new` and one `refcell.get` each, in `delay` and in its inlined copy in `fetchUser`'s async state, in both
   views: +16 occurrences (216 → 232).
4. **Requirements startup row, #7528 (L0c2).** Intended: on the Prepared lane a module binding's TDZ check refuses
   ("has no Prepared throw"). The shared `startupFiles` fixture reads an imported `let` in `<module-init>`, so the
   program no longer prepares under this file's native string policy.
5. **Resources, #7378 (Perf4).** Intended: the ledger's layout audit moved from every query to the phase boundaries
   (freeze, seal, the physical-module validator stage). #7378 moved ~20 test files' assertions to those boundaries
   and missed this file.

## Implementation Plan

- (1) Move `runsAtStartup` to `src/ir/program/startup.ts`, the module of the `IrModuleInitPlan` type it reads, which
  has no frontend imports; both importers (`program-physical-plan.ts`, `compiler/ir-program-presentation.ts`) take
  it from there. No duplicate; no behaviour change.
- (2) Not fixed here: needs a design decision (the producer lowers the leaves into the Prepared program, or the leaf
  IR is generated at build time). Reported to the lead.
- (3) The census pin becomes 232, with the reason beside it.
- (4) The row keeps its premise (two modules, initializer owners, no output) with a local `var` fixture that needs no
  TDZ check; the shared fixture is unchanged for its other users.
- (5) As #7378 did elsewhere: the prerequisite row refuses by the end of reservation (`freezeReservations`); the
  mutation rows refuse at the seal, or after it at `verifyLayout` (the validator stage's audit), and leave the ledger
  `failed`. Checked that the same boundaries pass on an unmutated setup.

Code-quality criterion: a pure move of one function, no new helper, no test row removed.

## Result

- Requirements 35/35, resources 155/155. Invocation consumer: the #7502 edge is gone; the #7619 edge remains (see 2).
- `check:prepared-bytes`: 805 rows identical, base `1a5c3c3f` vs head.
