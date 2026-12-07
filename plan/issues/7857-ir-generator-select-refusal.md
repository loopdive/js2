---
id: 7857
title: "Refuse sync generators at select on host-free lanes (no claim-then-withdraw)"
status: done
completed: 2026-12-06
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
related: [7850, 7858]
# 2026-12-06: one option line at each of the three selection-option sites, next to bigIntOperandOption (#7525),
# plus its import. The sites are where the lanes build their selection options; there is no subsystem module to move
# them to.
loc-budget-allow:
  - src/codegen/index.ts
  - src/ir/integration.ts
  - src/ir/backend/linear-integration.ts
  # select.ts re-exports the option for codegen, as it does isAsyncIrReady, so codegen gains no new import edge into ir/.
  - src/ir/select.ts
# 2026-12-06: the same option line, inside the two functions that build the selection options.
func-budget-allow:
  - src/codegen/index.ts::planIrOverlay
  - src/ir/integration.ts::compileIrPathFunctions
---

# Refuse sync generators at select on host-free lanes (no claim-then-withdraw)

Child of [#7848](./7848-ir-standalone-native-generators.md). It comes before #7858 and #7850.

## Problem

The IR selector claims a sync generator declaration (`select.ts`: the generator arm buckets only async generators and
generator methods). `from-ast.ts` then always throws `refuseIrGenerator`, because no IR lowering exists. The function
is demoted after the claim, which CLAUDE.md forbids ("refuse at select, never claim a unit and then withdraw it").

Probe on main 7dcd55d8, 2026-12-06, with `function* gen(n:number){yield n; return;} export function run(){gen(1); return 1;}`:

| Lane | `irPostClaimErrors` | `[IR-FALLBACK]` warnings | `irCompiledFuncs` |
|---|---|---|---|
| gc (JS host) | `build:gen` | 1 | `["run"]` |
| standalone | `build:gen` | 1 | `["run"]` |

## Implementation Plan

Scope, per the lead's decision (2026-12-06): host-free lanes only. The JS-host lane is frozen, and its bytes may not
change without the project owner's OK.

- New `src/ir/generator-selection.ts`, a sibling of `async-selection.ts`. It holds the options interface
  `IrGeneratorSelectionOptions { refusesGeneratorFunctions?: true }` and `generatorSelectionOption(hostFree)`, which
  sets the option on host-free lanes only. This is the pattern of `bigIntOperandOption` (#7525).
- `IrSelectionOptions` extends it. The sync-generator arm of `whyNotIrClaimable` moves to `generatorSelectionRefusal`
  in the same module:
  - generator methods: `deferred-feature` (#7838);
  - a sync `function*`: `"generator-function"` when the option is set.

  Async generators are refused earlier, with the async functions, so the old `async-generator` check in that arm was
  unreachable and is dropped. `whyNotIrClaimable` now computes `isGenerator` once, before the modifier checks, instead
  of three times (the function-modifier, method-modifier and generator arms each tested `asteriskToken`), and shrinks.
- The option is set at the selection-option sites of the host-free lanes:
  - `codegen/index.ts` (`hostFreeEnvironment(ctx)`, next to `bigIntOperandOption`);
  - `ir/integration.ts` (`environment !== "javascript"`);
  - `ir/backend/linear-integration.ts` (the linear backend, always host-free).

  The Prepared path needs no option: its presentation contract refuses generator declarations before selection
  (`ir-program-presentation.ts`, #7848). `program-source-units.ts` builds a from-ast resolver, not selection
  options.
- `codegen/index.ts` imports the option through `select.ts`, which re-exports it as it does `isAsyncIrReady`. A
  direct import would add a codegen → ir edge to a module codegen did not import before, and `check:import-cycles`
  counts that pair (`twoWayDirEdges[codegen->ir]` 305 → 306).
- `IrFallbackReason` gains `"generator-function"`. `check-ir-fallbacks` classes it as deferred, like `async-function`,
  and `gen-ir-adoption.mjs` documents it.
- `refuseIrGenerator` stays in place: the gc lane still reaches it. On host-free lanes it is now unreachable, and its
  comment says so.

Reuse: the existing host-free option pattern and the existing fallback-reason vocabulary. No new mechanism.

## Known JS-host defect, left for the project owner

On the gc lane the claim-then-withdraw stays as it is: claimed at select, demoted at build. Fixing it the same way
would also refuse the generator's IR callers through the call-graph closure, which changes gc bytes. The JS-host lane
is frozen, so the owner decides.

## Effect on host-free IR coverage

A refusal at select spreads to callers through the call-graph closure. On standalone, wasi and linear, the IR caller
of a sync generator now goes to legacy as `call-graph-closure`; on main it was IR-compiled. Example: `run` in the probe
above, where `irCompiledFuncs` goes from `["run"]` to `[]`. The program still runs. This is the honest state: the
caller only looked IR before because the generator was demoted after the claim.

`tests/issue-3565.test.ts` site 4 exercised the #3565 "compound assign RHS has no numeric carrier" demote through a
generator for-of on standalone. That shape no longer reaches the demote on host-free lanes, and no non-generator shape
does: an `any` array, an `any` parameter, a Set, `JSON.parse` and an optional chain were probed, and all compile in
the IR. The test now runs the same shape on the gc lane, which still reaches it. It still pins the demote and the
result 3. Follow-up: when the gc lane is retired, this demote loses its last test. #7850 does not restore a host-free
path to it: site 4 runs on the ordinary pipeline, which keeps this refusal (corrected 2026-12-06).

## Acceptance

- Standalone: no post-claim error, outcome `generator-function` at `select` for `gen` and `call-graph-closure` for
  `run`, and the program still runs (legacy native generator). wasi: the same refusal. Covered by
  `tests/issue-7857-generator-select-refusal.test.ts`.
- Linear: the linear IR report shows `gen` refused at `select:generator-function` and `run` at
  `select:call-graph-closure`. On main both were demoted at build. Checked by probe only: the linear compile fails
  either way, because its legacy backend cannot compile `yield`, so no test can pin it through `compile()`.
- gc: unchanged. The same test pins the known `build:gen` demotion, so a later owner decision flips it on purpose.
- gc `byte-diff-corpus --corpus sample`: IDENTICAL on the gc rows. wasi rows may differ only in modules that declare
  a sync generator.
- `check:prepared-bytes` identical.
- `check:ir-fallbacks` passes.
- The existing generator tests keep their results (`issue-680`, `issue-2571-*`, `issue-2581-*`, `issue-7010-*`,
  `issue-3341-*`).
- `plan/log/ir-adoption.md` is regenerated for the new `generator-function` row; `gen-ir-adoption --check` passes.
- Code quality: one new module holds the sync-generator selection, and `whyNotIrClaimable` shrinks. There are three
  one-line option sites. Generator detection happens once in `whyNotIrClaimable`.
