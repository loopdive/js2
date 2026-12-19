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

**Module.** New `src/ir/dom-certification.ts` (layer `ir-core`, a compiler-boundaries row). It owns:

- the plan types (`IrStandaloneDomOperation`, `IrStandaloneDomCapabilityPlan`), lib-ownership predicates, the
  `typeof document` guard predicate;
- `certifyIrStandaloneDomProgram(checker, sourceFiles)` → one frozen plan:
  - `operation(node)`: the existing operation union. The member arms are dispatched by one lookup in the #8156
    table (`action`, `member`, receiver family of the row's `className`); the per-row shape checks stay as one arm
    per import. The two hand-written setter arms become one table-driven arm.
  - `handleType(type)`: the `capability-extern` value kind of `module-binding-value-kinds.ts`, `capability: "dom"`.
    The family comes from the lib-declared interface: `Node`, `Element`, `HTMLElement` and every lib interface that
    extends lib `HTMLElement` (`HTMLDivElement`, …) map to one element handle (`className: "HTMLElement"`, the
    class Calendar's slots already carry, so the bytes do not move); `Document` and `CSSStyleDeclaration` keep their
    own family. A user `declare class` never matches (`declarationsAreLibraryOwned`).
  - `moduleBinding(declaration, write)`: provenance. A slot is a top-level `let x: <handle> | null = null`. It is
    certified when every write is `null` or a certified producer result of its family, at least one write is a
    producer result, and every other use is a strict `null` comparison, a receiver of a certified operation, or a
    `dom-handle` argument. A producer result is a direct call of a certified factory (a top-level function with a
    handle return type whose body has one `const` local initialized by a certified operation, returned once, used
    otherwise only as a receiver or `dom-handle` argument). Callees resolve through import aliases, so a factory in
    another plan file certifies. Any slot that fails makes the whole plan undefined (all-or-nothing, as before).
  - The interaction plan still requires a closed component: every terminal of a plan source is a top-level
    function or the module init (the #4577 atomic-component rule, without names).
- `src/ir/dom-capability.ts` keeps the per-source authority detector `sourceTouchesIrStandaloneDomSurface` and the
  single-source entry `makeIrStandaloneDomCapabilityPlan(checker, sourceFile)`, which calls
  `certifyIrStandaloneDomProgram(checker, [sourceFile])`. No second implementation.
- Consumers: `select.ts` and `calendar-codegen-planning.ts` read `plan.sourceFiles` instead of `plan.sourceFile`;
  type imports move to `dom-certification.js`; `control-flow.ts` imports the guard from there.

**Deleted.** `certifyCalendarDomStorage`, `IR_STANDALONE_CALENDAR_TERMINAL_NAMES`,
`IR_STANDALONE_CALENDAR_DOM_BINDING_NAMES`, the `el`/`tag`/`css` name checks, the unread `owners` plan field.

**Acceptance (correctness).** Every test above passes unchanged; the 4576 failure set is identical; Calendar and
Builtins standalone binaries, IR on and off, are byte-identical to the base (sha256 below);
`npm run -s check:prepared-bytes` output identical; a non-certified write and a user `declare class Document` still
refuse. New `tests/issue-8169-dom-program-certification.test.ts`: cross-file factory certified only when the plan
gets both files, `HTMLDivElement` admitted, a slot written with a non-DOM value refused, user `Document` refused.

**Acceptance (quality).** No name whitelist left in DOM certification; no module or function over budget; no new
import cycle; `src/ir/dom-capability.ts` shrinks by more than the new module adds net of the deleted Calendar code.

## Result

Measured 2026-12-19 on this branch against its base `ab39d86381` (a second worktree at the base for every A/B).

**Moved and deleted.**

- New `src/ir/dom-certification.ts` (864 lines): plan types, lib-ownership predicates, handle families,
  `typeof document` guard, the operation census, slot provenance, `certifyIrStandaloneDomProgram`.
- `src/ir/dom-capability.ts` 1047 → 180 lines: the per-source authority detector and the single-source entry.
- Deleted: `certifyCalendarDomStorage`, `IR_STANDALONE_CALENDAR_TERMINAL_NAMES`,
  `IR_STANDALONE_CALENDAR_DOM_BINDING_NAMES`, the `el`/`tag`/`css` checks, the unread `owners` field. The two
  setter arms are one table-driven arm; member dispatch is one lookup in the #8156 rows.
- The plan field `sourceFile` became `sourceFiles`; `handleType` is new.
- Net src LOC: -5 (`check-loc-budget`); the two DOM modules together 1047 → 1044.

**Byte identity** (sha256 of `compile(..., { target: "standalone" })`, same on base and branch):

| Program | IR | sha256 |
|---|---|---|
| `dom/calendar.ts` | on | `2bd8d4bec01ee3bd80ea0f99f62941f0617ff43f65929faacc6ae53f2007896c` |
| `dom/calendar.ts` | off | `69167530ba825cca1465baec20024015a87c4979ae1af3fa53199c72cf0206c7` |
| `js/builtins.ts` | on | `b599a1cdfa9c643e89a8dc40c6640d5e8f585d4c1c36c4dc6bdccad3226b776b` |
| `js/builtins.ts` | off | `feea4f7bad115737fa66c3fb1e7c4c4afbd8036db1591236b9fcee4755a128ce` |

`npm run -s check:prepared-bytes`: output file identical to the base run (805 lines, 748 `bytes` rows).

**Tests.** All listed DOM tests pass unchanged (91 tests in the 10 files of the acceptance list, including the
provenance file). `tests/issue-4576-standalone-dom-builtins.test.ts` fails the same 14 tests as on the base. Ten
further DOM-adjacent files (`dom-containment`, `issue-2856-*`, `issue-5351`, `issue-6664`, `issue-6841`, …) fail the
same 42 tests on base and branch. New: `tests/issue-8169-dom-program-certification.test.ts` (5 tests).

**Behaviour that changed on purpose** (outside Calendar and Builtins):

- `document.createElement("div")` (`HTMLDivElement`) now gets a plan. A probe with a top-level
  `let slot: HTMLElement | null` written from `document.createElement("div")` threw a Wasm exception on the base
  (no DOM imports were emitted) and now renders `<div>` through the mock root, IR on and off.
- A dom@1-only source (no interaction) with a certified slot is now IR-claimed; before, its slot was never
  certified and legacy compiled it. Same DOM trace in the probe.

**Not done here.** No test262 sample: this checkout has no `test262/` tree; test262 sources never satisfy the
eight-import census, and `check:prepared-bytes` is unchanged. The multi-source ordinary pipeline
(`planMultiCalendar`) still builds one plan per source; the Prepared wiring is PR C.
