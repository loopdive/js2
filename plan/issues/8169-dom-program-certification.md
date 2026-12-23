---
id: 8169
title: "DOM capability: program-level certification with handle families and provenance storage (#8053 PR B)"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: medium
horizon: m
feasibility: hard
reasoning_effort: max
task_type: refactor
area: compiler, ir, capabilities, dom
sprint: current
goal: ir-full-coverage
parent: 8053
depends_on: [8156]
related: [4576, 4577]
regression_tests:
  - tests/issue-8169-dom-program-certification.test.ts
  - tests/issue-4577-dom-module-storage-provenance.test.ts
  - tests/issue-3523-ir-calendar-retirement.test.ts
# 2026-12-19 (#8169 review round 2): src/ir/integration.ts +1 line, the plan type now comes from the
# type-only contract module dom-capability-plan.ts, certifyIrStandaloneDomProgram from dom-certification.ts.
loc-budget-allow:
  - src/ir/integration.ts
import-cycles-allow:
  - codegen->ir: 304 # 2026-12-19 (#8169): calendar-codegen-planning.ts value-imports certifyIrStandaloneDomProgram from dom-certification.ts now that the single-source wrapper in dom-capability.ts is deleted (review finding 5); it was a type-only import before
---

# Program-level DOM certification

PR B of #8053. The ordinary standalone pipeline keeps its output; the Prepared wiring is PR C.

## Problem (measured on main `ab39d86381`, 2026-12-19)

`makeIrStandaloneDomCapabilityPlan` (`src/ir/dom-capability.ts`, 1047 lines) certifies one source file:

- It admits only three exact checker classes, `Document`, `HTMLElement` and `CSSStyleDeclaration`.
  `document.createElement("div")` returns `HTMLDivElement`, so a source using it gets no plan.
- Module storage is certified by `certifyCalendarDomStorage`, keyed to Calendar's names:
  `IR_STANDALONE_CALENDAR_TERMINAL_NAMES` (9 function names, plus a terminal count of 10),
  `IR_STANDALONE_CALENDAR_DOM_BINDING_NAMES` (5 slot names), a factory called `el` with parameters `tag` and `css`.
- A helper in another file (`helpers.ts` returning a `createElement` result) cannot be certified: the plan sees one
  file.

Tests that pin the current behaviour (all pass on the base except the 14 pre-existing failures named below):
`tests/issue-4577-dom-module-storage-provenance.test.ts` (the five slots, the use census, the aliased factory, a
sixth slot, an extra terminal, a reassigned factory local, the second-source near misses),
`tests/issue-4577-*.test.ts`, `tests/dom-capability-adapter.test.ts`, `tests/issue-4398-capability-registry.test.ts`,
`tests/issue-3522-ir-builtins-retirement.test.ts`, `tests/issue-3523-ir-calendar-retirement.test.ts`,
`tests/issue-8156-dom-capability-op-table.test.ts`, `tests/playground-example.test.ts`.
`tests/issue-4576-standalone-dom-builtins.test.ts` already fails 14 tests on the base (two missing test262 files,
a terminal census of 41 vs 37, a JS-environment expectation); this PR must leave that set unchanged.

## Implementation Plan

Revised after the first adversarial review (verdict FAIL, 10 findings; see "Review round 1" below).

**Modules** (each a `compiler-boundaries` row: layer `mixed-needs-split` because they import the TS wrapper,
destination `frontend-ts`, owner 8169, a module-specific `nextBoundary`):

- `src/ir/dom-handle-family.ts` — lib.dom facts: `isLibraryDeclaration`, `declarationsAreLibraryOwned`,
  `declaringInterfaceName`, `isLibDomSurfaceDeclaration`, the handle families (`IrStandaloneDomFamily`,
  `domHandleFamily`, `exactDomFamily`), `ambientDocumentSymbol`, and `LIB_DOM_SURFACE_INTERFACES`, derived from
  the handle interfaces plus the table's `declaredBy` column (the old `IR_STANDALONE_DOM_DECLARATION_OWNERS` and
  `libInterfaceFamily` lists become this one source).
- `src/ir/dom-operation-census.ts` — the operation union, the `typeof document` guard, and the census. A member
  access resolves to one row of `src/shared/contracts/dom-capability-ops.ts`; `memberOperation` dispatches on
  `row.action` (`get`/`set`/`method`) and reads the import name and the declaring lib interfaces from the row.
  The one per-import fact the table does not carry is the method argument ABI (`METHOD_ARGUMENTS`, a mapped type
  over the method import names).
- `src/ir/dom-slot-provenance.ts` — factories and module slots. A slot is any top-level binding whose checker type
  holds a handle (a family, or a union with a family member). It gets typed `capability-extern` storage when it
  is `let x: <family> | null = null` and every write is `null` or a certified producer result and every other
  use is a strict null comparison or a hand-off to a certified operation.
- `src/ir/dom-capability-plan.ts` (round 2) — the type-only plan contract (destination `ir-core`) that
  selection, lowering and codegen consume.
- `src/ir/dom-certification.ts` — `certifyIrStandaloneDomProgram`: census, interaction mode,
  the closed-component check, slots. An unprovable slot refuses an interaction plan (one closed authority) and
  keeps ordinary storage in a dom@1 plan (the provider's subtree check guards its reads at run time, as on the
  base, where dom@1 never certified a slot).
- `src/ir/dom-capability.ts` — only the per-source authority detector.
- `src/codegen/standalone-dom-callback-authority.ts` — `reserveStandaloneDomDirectCallbackDispatch`: the direct
  front end's request covers the whole certified callback population and completes an earlier IR reservation
  (which may only be a subset of it) before sealing. `calendar-codegen-planning.ts` calls it at the pre-body
  boundary unconditionally (the `directBodiesWillEmit = !irFirst` parameter is gone).

**Deleted.** `certifyCalendarDomStorage`, `IR_STANDALONE_CALENDAR_TERMINAL_NAMES`,
`IR_STANDALONE_CALENDAR_DOM_BINDING_NAMES`, the `el`/`tag`/`css` name checks, the unread `owners` plan field,
`makeIrStandaloneDomCapabilityPlan`, the `handleType` plan member (no production caller; PR C adds it with its
first consumer), the setter switch and cast, the hard-coded owners and import names of the operation arms, the
duplicated lib-path test in the detector, and the impossible `planned` checks.

**Acceptance (correctness).** The DOM acceptance tests pass; the 4576 failure set is identical; Calendar and
Builtins standalone binaries, IR on and off, are byte-identical to the base; `check:prepared-bytes` output
identical; the reviewer's probes render on the branch wherever they rendered on the base; non-Calendar
interaction programs compile and dispatch clicks IR on and off.

**Acceptance (quality).** No name whitelist; no module over 500 lines; no function over budget; dispatch by
table row; one source for lib-interface families; no new import cycle (one granted two-way edge, below).

## Review round 1 (2026-12-19, verdict FAIL) — outcome per finding

| # | Finding | Outcome |
|---|---|---|
| 1 | Non-Calendar interaction program certified, IR-on compile fails "dispatcher was not reserved before component sealing" | **Fixed at the root.** Cause: `reserveDirectCallbacks(ctx, !irFirst)` assumed IR-first retains every callback owner. Selection demoted `make`/`paint`/`main` (`call-graph-closure`, `body-shape-rejected`), so the direct front end compiled the `addEventListener` callbacks but nobody reserved the dispatcher. Worse, when the IR retained *some* owners (Calendar plus an unrelated exported listener), the IR reserved only its own and the direct callback compiled without authority: the binary validated and **trapped `unreachable` on click** (probe `partial4`, IR on, on the branch head before this fix). Now the direct front end always reserves its full population and completes an IR subset reservation before sealing. The same cause made `tests/issue-3523-ir-calendar-retirement.test.ts` "typed DOM ABI import occupant" an `it.fails` (#8117): it now passes and is a plain `it`. |
| 2 | dom@1 programs with unprovable slots lost their plan and trapped | **Fixed.** `certifyDomModuleSlots(..., closedStorage)`: unprovable slot → `moduleBinding` undefined (ordinary storage) for dom@1, plan refused for interaction. All nine probes render as on the base. |
| 3 | Slot detection syntactic; `HTMLElement \| undefined`, `type M = …` skipped the census; "≥1 producer write" a disguised whitelist | **Fixed.** Slots are classified by checker type (`holdsDomHandle`); only `<family> \| null` with a null initializer is storable (typed storage has one empty value). The producer-count rule is dropped: a slot that only ever holds null carries no handle, so there is no authority reason. The #4577 "sixth binding" test now pins the provenance rule instead: an unused sixth slot certifies, a sixth slot with a forged write refuses the interaction plan. |
| 4 | `handleType` has no production caller | **Removed**; PR C adds it with its consumer. |
| 5 | `makeIrStandaloneDomCapabilityPlan` wrapper | **Deleted**; `calendar-codegen-planning.ts` and the #4577 test call `certifyIrStandaloneDomProgram(checker, [sourceFile])`. This makes one new value edge `codegen → ir` (it was type-only), granted in the frontmatter. |
| 6 | Hand lists in the operation arms | **Fixed.** `memberOperation` switches on `row.action`; import names and declaring interfaces come from the row. `className` is right as the ABI receiver family (it feeds the descriptor keys, so changing it would move bytes); lib.dom truth is a separate fact, now the table's `declaredBy` column (`style` → `ElementCSSInlineStyle`, `textContent`/`innerHTML` → `Element`, `addEventListener` → `HTMLElement`/`EventTarget`, checked against the compiler's lib). Families and the detector's interface set derive from one map in `dom-handle-family.ts`. |
| 7 | 864-line mixed module | **Split** into the four modules above (81 / 116 / 459 / 232 lines). The `buildIrUnitInventory` import is not a layering problem: certification is a frontend checker analysis (destination `frontend-ts`), and the inventory is the AST-inventory half that `identity.ts`'s own boundary row keeps there. |
| 8 | Impossible defensive branches | **Removed**: the slot statement-parent checks, `register`'s and `operation`'s `planned` checks. |
| 9 | Naming | `IrStandaloneDomFamily`, `exactDomFamily`, operation fields `receiverFamily`/`resultFamily`. |
| 10 | Duplicated lib.dom path test | The detector calls `isLibDomSurfaceDeclaration`, which shares `libraryFile` with `isLibraryDeclaration`. |

## Review round 2 (2026-12-19, verdict FAIL) — outcome per finding

| # | Finding | Outcome |
|---|---|---|
| 1 (high) | The census certified listeners the dispatcher drops: click trapped `unreachable` | **Fixed.** `argumentFits` (`dom-operation-census.ts`) accepts a `native-callback-zero-void` argument only when `makeIrHostVoidCallbackResolver` (`host-extern.ts`) serves the call, the same resolver both front ends lower with, so the plan is the one authority root. `collectStandaloneDomCallbackAuthorityPlans` now throws on a plan listener the resolver refuses instead of skipping it. Refusal tests: empty body, expression body, parameter, value-returning, async. |
| 2 (medium) | A top-level binding spelled like a provider import was certified; the binary failed provider validation | **Fixed.** `certifyIrStandaloneDomProgram` refuses when any top-level binding (function, class, enum, namespace, variable incl. destructuring, import) of a plan source is in the dom@1 or dom-interaction import-name set. The #3523 typed-DOM-ABI occupant test now asserts the refusal: only `env::__date_now` is imported, every DOM-touching terminal is refused at select with no prepared component, the four DOM-free helpers stay IR-emitted. The `it.fails` → `it` flip still holds. Note: this also refuses occupants that were served before (`function global_document()`, a used `let Element_set_innerHTML`, `class Node_appendChild`); an unused `let` occupant is dropped by the front end before certification and still renders. |
| 3 | Layering | New type-only contract module `src/ir/dom-capability-plan.ts` (boundary row, destination `ir-core`): `IrStandaloneDomFamily`, `IrStandaloneDomArgumentBoundary`, `IrStandaloneDomOperation`, `DomModuleBindingCertifier`, `IrStandaloneDomCapabilityPlan`. `select.ts`, `from-ast.ts`, `dom-boundary.ts`, `calendar-resolvers.ts`, `integration.ts` and the codegen import the types from it. The duplicate argument-boundary union in `dom-boundary.ts` is folded in. Codegen reaches certification only through `dom-certification.ts` (`control-flow.ts` included, via a re-export of `conditionRequiresDocumentPresence`). The `dom-capability.ts` boundary row now matches its siblings (frontend-ts, owner 8169). |
| 4 | `factoryResultFamily` checked one return, not every path | **Fixed.** The one `return` must be the body's last statement. `factoryFallOff` refuses. |
| 5 | Unreachable `materialized` branch; redundant re-check | `existing.materialized` is an invariant throw; the post-merge `hasReservedStandaloneDomCallbackDispatch` re-check is gone. |
| 6 | Always-true `name.text === row.member` | Removed. Calls are checked only by their resolved signature; `memberIsDeclaredByRow` applies to gets and sets. |
| 7 | Nits | `8117` count for issue-3523 is 6. Follow-up [#8175](./8175-rename-calendar-named-dom-capability-seam.md) for the Calendar-named generic seam (touches `codegen/index.ts` and `integration.ts`, which the open host-removal slice #8262 also edits). The mixed IR on/off test asserts that IR on keeps Calendar's `main` (and IR off does not), that `extra` is legacy-compiled, and that a Calendar click changes the render. |

**Probes `.tmp/rv2`** (mock DOM, every listener clicked; base = `80b3ebe1a2`, round 1 = `5949a18289`, round 2 = this head; IR on and off give the same verdict in every row):

| Probe | Base | Round 1 | Round 2 |
|---|---|---|---|
| c1 `cbParam`, `cbReturn`, `cbAsync` | refused | click traps `unreachable` | refused |
| c1 `factoryFallOff` | refused | run-time authority violation | refused |
| c1 `ok`, `localListener`, `factoryShadow`, `exported2` | refused | renders, clicks dispatch | same as round 1 |
| c1 forged receivers (`castRecv`, `anyRecv`, `paramForge`, `forgeChild`, `guardHide2`) | refused | run-time authority violation (the provider guard) | same as round 1 |
| c1 other 15 | refused | refused | refused |
| c2 (11 cases) | refused | renders / authority violation / refused | same as round 1 |
| c3 `cal` | renders | renders | renders |
| c3 `calOcc` | refused | provider validation fails | refused |
| c3 `calCbParam` | click traps | click traps | refused |
| c4 `occApp` | refused | IR on renders, IR off provider validation fails | refused |
| c4 `occDoc` | refused | renders | refused |
| c4 `occVar` (unused) | refused | renders | renders |
| c5 `mixed` | refused | renders, clicks dispatch | same |
| c6 `braced`, `unbracedIf` | refused | renders, clicks dispatch | same |
| c6 `emptyBody`, `exprBody` | refused | click traps | refused |
| c7 `occVarUsed`, `occClass` (new) | refused | renders | refused |

## Result

**Round 2 (2026-12-19, head after merging main `f9ceb4379d`).** Calendar and Builtins standalone sha256, IR on and
off, are unchanged (the four hashes below) and identical to main `f9ceb4379d`. `npm run -s check:prepared-bytes`:
identical to main `f9ceb4379d` (805 lines). Tests: `tests/issue-8169-dom-program-certification.test.ts` 23/23
(9 new: an interaction control, five callback refusals, a fall-off factory, two import-name occupants; all 8
refusals fail on the round-1 head), `tests/issue-3523-ir-calendar-retirement.test.ts` passes, 9 further DOM
acceptance files 95/95, `tests/issue-4576-standalone-dom-builtins.test.ts` fails the same 14 tests as main.
Gates: typecheck, the ratchet chain (one `loc-budget-allow` for `src/ir/integration.ts` +1, see frontmatter),
dead-exports, import cycles (the round-1 grant, unchanged), compiler-boundaries (inventory valid; no new
enforced edge).

**Round 1:**

Measured 2026-12-19 on this branch against its base `80b3ebe1a2` and the pre-fix branch head `3b59e31513`; after merging
main `a447ae8b9e`, bytes, `check:prepared-bytes`, the probes and the tests were re-run against that main.

**Byte identity** (sha256 of `compile(..., { target: "standalone" })`, identical to the base and to main `a447ae8b9e`):

| Program | IR | sha256 |
|---|---|---|
| `dom/calendar.ts` | on | `2bd8d4bec01ee3bd80ea0f99f62941f0617ff43f65929faacc6ae53f2007896c` |
| `dom/calendar.ts` | off | `69167530ba825cca1465baec20024015a87c4979ae1af3fa53199c72cf0206c7` |
| `js/builtins.ts` | on | `b599a1cdfa9c643e89a8dc40c6640d5e8f585d4c1c36c4dc6bdccad3226b776b` |
| `js/builtins.ts` | off | `feea4f7bad115737fa66c3fb1e7c4c4afbd8036db1591236b9fcee4755a128ce` |

`npm run -s check:prepared-bytes`: output identical to the pre-fix head and to main `a447ae8b9e` (805 lines, 748
`bytes` rows).

**Reviewer probes** (`.tmp/rv`, run against a mock DOM root; base = `80b3ebe1a2`):

| Probe | Base | Branch |
|---|---|---|
| `inter2`, `inter3` (non-Calendar interaction) | no plan, 0 imports, traps | plan, 10 imports, renders and updates after two clicks, IR on and off |
| `partial4` (Calendar + an unrelated exported listener, mixed IR/direct owners) | no plan (Calendar name whitelist), traps | renders and dispatches both owners' clicks; the pre-fix branch head trapped `unreachable` on click with IR on |
| dom@1 unprovable slots (`slotAlias`, `slotParamWrite`, `factoryLeak`, `factoryOverload`, `neverWritten`, `noInit`, `varSlot`, `looseEq`, `returnSlot`) | 8 imports, renders | identical output |
| forged writes through `\| undefined`, `type M`, parenthesized slots | provider authority violation at run time | identical (no typed storage; interaction variants refuse the plan) |
| `div`, `slotNodeType` (lib `HTMLDivElement`, `Node` slot) | no plan, traps | plan, renders |
| `factoryParamReturn` (appends `body` to itself) | no plan, traps | plan; the mock's `contains` recurses (program error a real DOM rejects) |
| every other `cases1-3` probe | — | same plan verdict and render as the base |

**Tests.** `tests/issue-8169-dom-program-certification.test.ts` (14 tests: cross-file factory, `HTMLDivElement`,
forged write, user `Document`, five dom@1 slot shapes that keep rendering, checker-typed slots, two interaction
programs IR on/off after clicks, mixed IR/direct callback owners, `HTMLDivElement` slot render). The 11 DOM
acceptance files pass (123 tests). `tests/issue-4576-standalone-dom-builtins.test.ts` fails the same set as the
pre-fix head; the ten DOM-adjacent files fail the same 43 tests on both.

**Not done here.** No test262 sample: this checkout has no `test262/` tree, and test262 sources never satisfy the
eight-import census. The multi-source ordinary pipeline still builds one plan per source; the Prepared wiring is
PR C.
