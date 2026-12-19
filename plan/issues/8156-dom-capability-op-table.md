---
id: 8156
title: "DOM capability: one operation table for the dom@1 and dom-interaction@1 imports (#8053 PR A)"
status: done
created: 2026-12-19
updated: 2026-12-19
completed: 2026-12-19
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: compiler, ir, capabilities, dom
sprint: current
goal: ir-full-coverage
parent: 8053
depends_on: []
related: [4576, 4577]
---

# One operation table for the DOM capability imports

PR A of #8053. A pure refactor with no change in output.

## Problem (measured on main `8fabe15805`, 2026-12-19)

The ten DOM imports (`dom@1`: 8, `dom-interaction@1`: 2) were written out by hand three times:

- `src/dom-capability-contract.ts`: `DOM_CAPABILITY_IMPORTS` and `DOM_INTERACTION_CAPABILITY_IMPORTS` (name, params,
  results), plus the two private descriptor-key sets, which repeat each name with its class, action, member and arity.
- `src/ir/dom-capability.ts`: `IR_STANDALONE_DOM_BUILTINS_IMPORTS` and `IR_STANDALONE_DOM_INTERACTION_IMPORTS`.
- `src/capability-registry.ts`: the `dom` and `dom-interaction` entries map the contract lists again into provider
  imports.

Adding one DOM operation meant five edits. The plan's claims still hold on this main: the files did not move, and
the registry entries already read the contract lists.

## Implementation Plan

- **Module.** New `src/shared/contracts/dom-capability-ops.ts` (layer `foundation`, row added to
  `scripts/compiler-boundaries.json`). Data plus the two filters that read it:
  - `DOM_CAPABILITY_HEADERS`: per capability, its ABI version and ordered permission list;
  - `DOM_CAPABILITY_OPS`: one frozen row per operation with capability id, Wasm import name, descriptor class (`null`
    for the declared global `document`), action (`global`/`get`/`set`/`method`), member, params, results, string
    argument (`stringArg`: the argument that carries a native string). The descriptor arity is `params.length`, so
    it is not stored twice. (The first draft also had a per-row `permission` column; no code read it, so the
    review round dropped it.)
  - `domCapabilityOps(id)`, `DOM_CAPABILITY_IMPORT_NAMES`, `DOM_INTERACTION_IMPORT_NAMES`, and the
    `DomCapabilityImportName<id>` type.
- **Derived.**
  - `src/dom-capability-contract.ts`: the import lists, the name sets and both descriptor-key sets come from the
    rows. `isDomCapabilityImportDescriptor` and `isDomInteractionImportDescriptor` share one `descriptorKey`, and
    the special case for `global_document` becomes the row's `global` action.
  - `src/capability-registry.ts`: the contract lists now carry `kind: "func"`, so both entries pass them to
    `provider` directly instead of mapping them.
  - `src/ir/dom-capability.ts`: reads the two name lists from the table.
- **Duplicates removed.** `IR_STANDALONE_DOM_BUILTINS_IMPORTS`, `IR_STANDALONE_DOM_INTERACTION_IMPORTS`,
  `IrStandaloneDomImportName`, the hand-written descriptor keys, the registry's two mapping lambdas, and the unused
  `DOM_CAPABILITY_ABI_NAMESPACE`/`_VERSION` exports.
- **Out of scope.** The per-member certification in `makeIrStandaloneDomCapabilityPlan` is still written per
  operation (PR B). The runtime adapter (`src/runtime/dom-capability-adapter.ts`) keeps its typed per-import
  implementations.
- **Correctness criteria.** Every existing DOM capability test passes unchanged. The Calendar standalone binary and
  its adapter manifest are byte-identical. `check:prepared-bytes` is unchanged.
- **Quality criteria.** No hand-written DOM import-name list is left outside the table. Net `src/` LOC ≤ 0. Import
  cycles do not grow.

## Result

- Regression test: `tests/issue-8156-dom-capability-op-table.test.ts` (4 tests; 3 after the review round, below). It checks that the contract and IR
  name lists, the registry providers and permissions, and the descriptor checks all equal the table, and that each
  row's permission and string sites fit its header and signature.
- `src/` net LOC: +156 / -167 = **-11** (new module 81 lines).
- Byte identity: `website/playground/examples/dom/calendar.ts`, `target: "standalone"`, `experimentalIR` true and
  false. The binary sha256 (`2bd8d4be…` IR, `69167530…` direct), the import list and the adapter-manifest hash are
  identical on base `8fabe15805` (measured before the first edit) and on this branch.
- `npm run -s check:prepared-bytes`: output identical to base.
- `check:import-cycles`: OK, no growth. `check-compiler-boundaries --mode inventory`: inventory valid.
- Tests, branch vs base worktree at `8fabe15805`, same verdicts and the same failing test names:
  - pass on both: `dom-capability-adapter` 3/3, `issue-4576-ir-ascii-case-selection` 1/1,
    `issue-4577-dom-interaction-bridge` 7/7, `issue-4577-dom-module-storage-provenance` 18/18,
    `issue-4577-standalone-calendar-retirement` 11/11, `issue-3522-ir-builtins-retirement` 7/7,
    `issue-3523-ir-calendar-retirement` 14/14, `playground-example` 1/1;
  - fail on both, with the same 42 failing tests (they compile with `target: "gc"` or read a missing `test262/`
    checkout): `issue-4576-standalone-dom-builtins` 14, `issue-2856-calendar-residuals` 16, `dom-containment` 4,
    `issue-4577-standalone-clock-capability` 2, `issue-7091-ir-platform-externs` 2, `issue-4398-capability-registry` 4.
- After merging main `28c06ec805` (JS-host removal slice 4f landed, which edits the contract and the registry):
  the Calendar binaries and the adapter manifest equal a build of that main, `check:prepared-bytes` equals that
  main's, and `issue-4398-capability-registry` (22/22) and `issue-4577-standalone-clock-capability` (23/23) now
  pass on both, with the DOM tests above still passing.

### Review round (fresh-context review: PASS WITH NITS, 2026-12-19)

- Every table column now has a `src/` reader: the header `version` and `permissions` feed the registry
  (`domCapability(id)` in `src/capability-registry.ts`), `stringArg` derives the runtime's
  `DomCapabilityStringSite` type, the rest feed the contract lists and descriptor keys. The per-row `permission`
  column had no reader and is gone.
- Derived types: the IR operation's `importName` fields are `DomCapabilityActionImportName<"get">` etc.; the
  runtime's `DomCapabilityImports`/`DomInteractionImports` are key-checked against the table (a missing or extra
  key is a type error, checked with a probe); the runtime's own `DomCapabilityImportName`/`DomInteractionImportName`
  aliases and the contract's `DomCapabilityImportContract`/`DomInteractionImportContract`,
  `DOM_CAPABILITY_IMPORTS`, `DOM_INTERACTION_CAPABILITY_IMPORTS` and the two `*_PERMISSIONS` exports are replaced
  by `domCapabilityImportContracts(id)` and the shared types. `DOM_CAPABILITY_OPS` is module-private.
- The regression test now pins a literal snapshot of the ten published imports (name, params, results, descriptor
  intent) and the two headers, without casts (3 tests).
- `src/` net LOC vs main `b4e8d25a71`: +232 / -235 = **-3**.
- Calendar binaries, import list and adapter-manifest hash: identical to before the round (which equalled main);
  `check:prepared-bytes` identical.
- Tests: new test 3/3; `dom-capability-adapter` 3/3, `issue-4398-capability-registry` 22/22, all four
  `issue-4577-*` files (59/59), `issue-3522-ir-builtins-retirement` 7/7, `issue-3523-ir-calendar-retirement`
  14/14, `issue-4576-ir-ascii-case-selection` 1/1, `playground-example` 1/1. The other 33 `issue-3522-*`/
  `issue-3523-*` files: 395/402; the same 7 tests (`super-accessor` 4, `private-method-call-sites` 2,
  `module-init-discovery-static` 1) fail on a main `b4e8d25a71` worktree.
