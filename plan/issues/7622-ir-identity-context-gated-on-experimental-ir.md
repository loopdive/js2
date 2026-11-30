---
id: 7622
title: "IR planning identity context is built only with experimentalIR or trackIrOutcomes, so a diagnostic flag changes the answer"
status: done
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
completed: 2026-11-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: core-semantics
related: [7620, 7558, 7650]
# 2026-11-28: +1 line each for the one `irEnabled` field and its setter-reader gate; neither splits further.
loc-budget-allow:
  - src/codegen/class-bodies.ts
  - src/codegen/context/types.ts
  # 2026-11-29: createProgramCodegenContext lives in index.ts (+6), which already imports ir/identity and
  # ir/planning-identity; in context/create-context.ts it added two codegen->ir value edges (import-cycles ratchet).
  - src/codegen/index.ts
---

# #7622 — the IR identity context gate breaks IR-off namespace calls and namespace values

## Problem

With `experimentalIR: false`, a namespace whose module exports a function is broken:

- A call through it (`d.bump()` behind `import * as d`, or `N.f()` on a TypeScript `namespace`) throws a
  `WebAssembly.Exception`.
- The namespace object as a value is broken too, with no call through it: `Object.keys(d)` reads as empty, and
  passing it on (`rd(d)`) throws. Found by the #7625 release review.

Adding `trackIrOutcomes: true`, a diagnostic flag, makes the same programs return the right answer. Found while
planning #7620 (side finding R1, also reported by S7).

### Repro

```ts
// entry.ts
import * as d from "./dep";
export function main(): number { d.bump(); return d.g * 10 + 3; }
// dep.ts
export let g = 1; export function bump(): void { g = 2; }
```

### Measured

Measured on 2026-11-28 on `ada18e6bb6` (head of PR #7558) and on origin/main `01c9284f78`, with node v22.23.5. The
two bases give identical answers. Probe: `.tmp/p7620/side.mts` in the c8-7620 worktree (`compileMulti` or `compile`,
then `main()`).

| program | node | IR on | IR off | IR off + `trackIrOutcomes: true` |
| --- | --- | --- | --- | --- |
| the repro above | 23 | 23 | throws | 23 |
| `import * as d; d.f(); return 5;` (dep exports only `f`) | 5 | 5 | throws | 5 |
| single file: `namespace N { export function f() { return 4; } }`, `return N.f() + 1` | 5 (TS semantics) | 5 | throws | 5 |
| `import { f } from "./dep"; return f() + 1;` (named import) | 5 | 5 | 5 | 5 |

Each cell is the same on standalone and on gc.

The namespace object as a value, measured on 2026-11-28 on origin/main `4aa8ea4c46` (probe `nsval.mts`), with
`dep.ts` = `export function f(): number { return 4; } export const g = 1;`:

| program | node | IR on | IR off | IR off + `trackIrOutcomes: true` |
| --- | --- | --- | --- | --- |
| `return Object.keys(d).length;` | 2 | 2 | 0 | 2 |
| `function rd(ns) { return ns.g + 1; } return rd(d);` | 2 | 2 | throws | 2 |

### Cause (read from the code, confirmed by the `trackIrOutcomes` column)

- `generateMultiModule` (`src/codegen/index.ts:9767`, condition at 9769-9777) and `generateModule` (`index.ts:5435`)
  build the IR planning identity context, and with it the Program ABI session, only when
  `options.experimentalIR || options.trackIrOutcomes`.
- Four exact callable lookups resolve a declaration to its function through
  `ctx.programAbiSourceCallables.identityContext`, and decline without it:
  - `tryRuntimeNamespaceMemberCall` (`src/codegen/expressions/calls.ts:2800`);
  - the function arm of `moduleSymbolNamespaceExports` (`src/codegen/module-namespace-value.ts:498-509`), which then
    declines the whole namespace object;
  - `currentNamespaceFunctionHandle` (`module-namespace-value.ts:756`);
  - `exactImportedTopLevelFunction` (`src/codegen/expressions/identifiers.ts:858`).
- With IR off, the static member call declines, the namespace object declines, and the receiver compiles to the null
  fallback, so the call throws. A namespace object read as a value declines in the same function arm, so
  `Object.keys(d)` sees no keys and `rd(d)` passes the null fallback on. A named import survives because its call takes the name-keyed `funcMap` path.
- The lines are at `ada18e6bb6`.


## Implementation Plan

Measured on 2026-11-28 on origin/main `c00c91962d`, the head at the time. Line numbers below are on that head.

### Which build step is gated, and should not be

- **The step that should not be gated:** building the IR planning identity context, and with it the Program ABI
  session. Two sites gate it on `options?.experimentalIR || options?.trackIrOutcomes`:
  - `generateModule`: `src/codegen/index.ts:5426`;
  - `generateMultiModule`: `index.ts:9884`.
- **Why it should not be gated.** The identity context is not IR lowering. It is the declaration → unit → function
  map that exact legacy lookups need, so its presence must not depend on whether the IR overlay or telemetry is on.
- **What stays gated, unchanged:** the IR overlay itself.
  - `makeIrPlanningAuthority` (`index.ts:2968`) is passed `options?.experimentalIR`.
  - `initializeMultiPreparedProgram` sets `irProgramCallableCutoverEnabled` from `!!options?.experimentalIR`
    (`multi-prepared-callable-orchestration.ts:160`).
  - `overlayEnabled` is `!!options?.experimentalIR && !ctx.fast` (`multi-prepared-program.ts:464`).
- **The second, coupled gate.** `multi-prepared-program.ts:466` seals the body boundary for the "identity context
  without IR" case:
  `if (options?.trackIrOutcomes === true && options.experimentalIR !== true) owner.sealBodyBoundary();`.
  Its condition repeats the first gate's telemetry half.
  - Measured: un-gating only the two `index.ts` sites makes **every** IR-off `compileMulti` fail, 55 of 55 probe
    graphs, with `multi-prepared-program:completion-order: owner is collecting, expected body-boundary-sealed`.
  - So `:466` asks the value two lines above it, instead of re-deriving one: `if (!overlayEnabled)
    owner.sealBodyBoundary();`. `overlayEnabled` is hoisted into a local that both the owner argument and the seal
    use.
  - This adds one case the throwaway patch did not test: `fast` mode with `experimentalIR` on, where the overlay is
    already off and the owner now seals. The byte gate's IR-on × `fast` lane covers it.

**Change.** Three conditions:

1. `index.ts:5426` builds the context unconditionally.
2. `index.ts:9884` builds the context unconditionally.
3. `multi-prepared-program.ts:466` seals whenever `overlayEnabled` is false.

A throwaway patch (since reverted) made every row of the Measured table answer like
node with IR off: `nsImport_bump` 23, `import * as d; d.f()` 5, TS `namespace` 5. No `trackIrOutcomes` is needed.
Its third edit was the equivalent `options?.experimentalIR !== true`. It differs from `!overlayEnabled` only in
`fast` mode.

### Readers that change

These readers already exist; with the IR overlay off, they now see a context or session where they saw `undefined`.

**Exact declaration → function lookups** (`programAbiSourceCallables.identityContext`). Each declines today with IR
off; after the change it answers. This is the intended change.

- `tryRuntimeNamespaceMemberCall` (`expressions/calls.ts`);
- `moduleSymbolNamespaceExports`' function arm and `currentNamespaceFunctionHandle` (`module-namespace-value.ts`,
  three reads);
- `exactImportedTopLevelFunction` (`expressions/identifiers.ts`);
- `runtimeNamespaceFunctionValueReceiver`'s caller path (`property-access.ts`);
- `named-this-call.ts`, `declarations.ts` and `multi-prepared-string-leaf.ts` (one read each).

**IR-planning readers** of the same field. With IR off they are reached only if the overlay runs, and the overlay
stays gated:

- `ir-fnctor-parameter-planning.ts` (3 reads);
- `ir-imported-call-planning.ts`;
- `program-abi-source-callable-planning.ts` (3 reads).

**Program ABI session readers** (`ctx.programAbiGlobals` / `programAbiExports` / `programAbiCallables` /
`programAbiSession`, created whenever the session exists, `context/create-context.ts:521-530`). These now run with
IR off. The counts are from `grep` on `c00c91962d`:

- `program-abi-planning.ts` (7);
- `index.ts` (7);
- `module-global-registration.ts` (6), the `assertModuleBindingsOpen` checks;
- `multi-prepared-string-leaf.ts` (5);
- `program-abi-import-planning.ts` (4);
- `multi-prepared-module-init-batch.ts` (4);
- `program-abi-finalization.ts` (3);
- `multi-prepared-scalar-leaf.ts` (3);
- `compiler-support-abi.ts` (3);
- `vec-access-exports.ts`, `native-promise-number-boundary.ts`, `multi-prepared-fibonacci-pair.ts`,
  `ir-overlay-finalize.ts`, `ir-imported-call-planning.ts`, `identifier-module-storage.ts` (2 each);
- `vec-define-writeback.ts`, `property-access.ts`, `program-abi-declared-globals.ts`, `multi-prepared-program.ts`,
  `multi-prepared-module-init-census.ts` (1 each).

The byte measurement below is the evidence that, outside the namespace lookups, these readers do not change output.
It covers the corpus, not a proof for every reader. The PR keeps the list and checks each reader that the gate's
corpus does not reach.

### Measured gc byte effect

Measured with the throwaway patch on `c00c91962d`, `experimentalIR: false`, sha256 of the binary, base vs patched.
Probe: `.tmp/p7620/idhash.mts`.

| corpus | gc | standalone |
| --- | --- | --- |
| `website/playground/examples/**/*.ts` (13 files, `compile`) | 13 / 13 identical | 13 / 13 identical |
| test262 `language/block-scope` + `language/statements/switch`, script files with their harness includes prepended (256 files; 87 compile on both base and new, 169 fail to compile on both) | 87 / 87 identical | 87 / 87 identical |
| 55 multi-file probe graphs (`cases`, `cases6`, `cases10`, `c-cases`, `a-cases`, `y-cases`; `compileMulti`) | 40 identical, 15 changed | 40 identical, 15 changed |

- **The 15 changed graphs are exactly the namespace-function ones:** `gap1c_importStarFnOnly`, `nsImport_bump`,
  `N0_nsReassignedFn`, `N_nsReassignedFnOwnF`, `N0c_nsNoCall`, `Na_thirdFileF`, `N0_noReassign`, `ns_cycle_read`, and
  `y-cases` `N0`, `Nb_entry_own_f`, `Na_third_file_f`, `N_value`, `N_no_reassign`, `N0_before_swap`, `Y_ns`.
  These are the intended diffs: the namespace object or static member call now resolves.
- **Success set: equal.** No program that compiles on the base fails on the patched compiler. The count of
  "compiles only on the base" is 0 in each corpus: playground 0, test262 sample 0, graphs 0, on gc and standalone.
  Every compile error is a compile error on both.
- **The IR-on lane is unaffected by construction.** It already builds the context. Edit 3 changes nothing when the
  overlay is enabled, except `fast` mode (see above).
- **Compile time** for this corpus, one run each, IR off: 3 min 10 s base, 3 min 27 s patched, about +9 %. A single
  run is noisy, so the acceptance asks for a proper measurement.

### Not measured (the implementer measures these; see the acceptance criteria)

- S7's 389-file sample.
- lodash-es.
- The full equivalence suite.
- Compile time over three or more runs.

## Acceptance criteria

- **Pin test.** A new `tests/issue-7622-ir-identity-context.test.ts` holds the four rows above, × standalone/gc × {IR on, IR off,
  IR off + `trackIrOutcomes`}, and compares each with node's answer (TS semantics for the `namespace` row).
  - It also pins the namespace object as a value, with IR off and the other lanes: `Object.keys(d)` (count and
    order), `rd(d)`, and `rd(d)` after `d.bump()` (the live value). Each is compared with node, run in a child
    process.
  - It is red on the base: the IR-off rows throw.
  - It is green after the fix.
  - Every row answers the same with and without `trackIrOutcomes`.
- **Equivalence suite first.** `node scripts/equivalence-gate.mjs` is the most important gate. It runs both on the
  base and on the change, and must report no new failure.
- **Success-set equality.** Every program that compiles on the base still compiles. The PR reports the count of
  programs that compile only on the base, per corpus; each count must be 0.
- **gc output byte-identical** for programs that use no namespace function call, base vs new, gc and standalone, IR
  off and on, plus IR on with `fast`:
  - S7's 389-file sample: S7's `.tmp/sample3.txt` (the copy #7530's plan names `.tmp/7530/sample3.txt`), the #7470
    single-file corpus;
  - the playground examples;
  - the test262 block-scope/switch sample above;
  - `tests/equivalence/`;
  - #7470's multi-file graphs.

  The expected diffs are listed in the PR: graphs with a namespace call of a function, as in the 15 above.
- **Compile time.** At least 3 runs each for base and new, on the corpus above. Report IR off and IR on separately,
  with the median and range. The IR-on delta must be about 0. The IR-off delta is reported against the measured
  single-run +9 %.
- **Code quality.**
  - One predicate governs "identity context present, IR overlay off": `overlayEnabled`, reused at `:466`, with no
    new flag.
  - No IR-only branch is added, and no second declaration → function map.
  - The budget gates pass.
  - An adversarial review verdict goes in the PR body.
- **No test262 regression** in the scoped `language/module-code|import|export` per-test diff, on standalone.

## Resolution

Fixed on `claude/7622-ir-identity-context-ungated`, merged up to origin/main `330caff2a8` (2026-11-28). The lead
chose (c) + (a) on 2026-11-28: IR off builds no Program ABI session, and the readers that used "a context or session
exists" as their IR signal now ask one explicit field.

### What changed

- **`createProgramCodegenContext`** (`context/create-context.ts`) replaces the duplicated build in `generateModule`
  and `generateMultiModule`.
  - Every compile builds the inventory and the identity context.
  - The Program ABI session is built only for IR and for the `trackIrOutcomes` census that observes it
    (#3525, `multiPreparedProgramAudit`). A plain IR-off compile does not plan, seal or publish a Program ABI.
- **`createCodegenContext`.**
  - The source-callable sidecar (`programAbiSourceCallables`) always gets the identity context. It is the
    declaration → function lookup the namespace readers use (`tryRuntimeNamespaceMemberCall`,
    `moduleSymbolNamespaceExports`, `currentNamespaceFunctionHandle`, `exactImportedTopLevelFunction`).
  - `ctx.irPlanningIdentityContext`, the module-init callable registry and the class/fnctor/type registries see the
    context only alongside a session, as on main.
  - The registry's "identity context without a session" refusal is gone. The registry already ran without a session
    in every other method.
- **`ctx.irEnabled`** (`CodegenOptions.experimentalIR`, set once in `createCodegenContext`). These consumers ask it
  instead of "a context or session exists":
  - `resolveClassAccessorParameterType` (`class-bodies.ts`): only IR promotes a setter to the dynamic carrier;
  - `compileExactAmbientShadowedModuleBinding` (#2176, `expressions/identifiers.ts`);
  - `declarationOwnsHandle` (#3796, `named-this-call.ts`);
  - the two #3522 forward-class finalizers in `generateModule`.
  - Why `experimentalIR` and not `overlayEnabled` (`experimentalIR && !fast`): on main these readers fired in IR on +
    `fast` too, because the context existed there. `overlayEnabled` would change IR on + `fast` bytes.
- **#7650** owns the two real answer fixes this keeps out: the #2176 read and the #3796 trampoline. With IR off, main
  answers both wrongly, and IR off + `trackIrOutcomes` answers them correctly.
- `multi-prepared-program.ts` and `issue-3525-multi-prepared-program-census.test.ts` are back to main. The owner
  exists only with a session (IR or the census), as before.

### Measured (2026-11-28/29, base = clean worktree at `330caff2a8`, new = this branch, node v22.23.5, 4 cores)

Bytes are sha256 of the binary, base vs new; gc and standalone give the same counts unless noted. "only base" is the
number of programs that compile on the base and not on the change. It is **0 in every cell**.

| corpus | IR off | IR on | IR on + `fast` | IR off + `fast` | IR off + `trackIrOutcomes` |
| --- | --- | --- | --- | --- | --- |
| playground (13) | 13/13 identical | 13/13 identical | identical (gc 13; standalone 12, 1 CE on both) | 13/13 identical | 13/13 identical |
| test262 block-scope + switch (256; 84 compile) | 84/84 identical | 84/84 identical | 256 CE on both | 256 CE on both | 84/84 identical |
| wide test262 sample (490; 320 compile) | 320/320 identical | 320/320 identical | 490 CE on both | 490 CE on both | not run |
| 55 multi-file graphs | 40 identical, 15 changed | 54/54 identical (1 CE on both) | 55/55 identical | 40 identical, 15 changed | 55/55 identical |
| 10-program probe (`compile`) | 20/20 identical | 20/20 identical | 20/20 identical | not run | 4 changed, now equal to IR off |
| IR-off toolchain compiles (eval interpreter, refusal, runtime provider, QuickJS adapter) | 4/4 identical | | | | |

- **The 15 changed graphs** are exactly the namespace-function graphs listed in the plan, in IR off and IR off +
  `fast`.
- IR off + `trackIrOutcomes` already resolved those graphs on main, so its 55/55 is the intended result. On the
  change it emits the same bytes as IR off in every corpus: playground 26/26, test262 512/512, graphs 110/110 entries.
- The probe's 4 IR off + `trackIrOutcomes` changes (`a1.ts` setter carrier, `a2.ts` forward-class field, gc and
  standalone) are main's telemetry-only bytes going away: each new hash equals the IR-off hash.
- The wide sample's 4 class programs that changed in the first cut (2 `class/dstr`, 2 setter) are identical again.
- **Pin test** `tests/issue-7622-ir-identity-context.test.ts`: 7 programs × gc/standalone × 5 lanes, each against node
  run in a child process (vitest's own import gives a namespace object with export-ordered keys). The 7 programs are
  the 4 above plus three namespace-as-value rows: `Object.keys(d)` (count and order), `rd(d)`, and `rd(d)` after
  `d.bump()`.
  - Base: 24/70 fail (the 6 namespace rows × gc/standalone × IR off and IR off + `fast`).
  - New: 70/70 pass.
- **Unit tests** touching the changed seams (`issue-3519*`, `3520*`, `3522*`, `3523*`, `3525*`, `3796`, `4025`,
  `4203`, `6436`, `7622`; 1,778 tests on base): the same 153 failures on base and new, no newly failing and no newly
  passing test. The 40 extra tests on new are the #7622 pin test.
- **Equivalence gate**, measured by the reviewer (RV-PR7623) on the PR head `f9c032d195`: no new regressions, and 2
  baseline failures now pass. My own sequential run was stopped after shards 1-4 of 8 on new, all exit 0.
- **IR-off compile time.** The +13 % of the first cut (Program ABI finalization in every IR-off compile) is gone.
  - Reviewer (RV-PR7623), 3 interleaved runs, IR off: median base 117.7 s, PR 112.0 s. The PR's mean is +1.7 %,
    and the ranges overlap.
  - Mine, test262 block-scope + switch, 512 compiles, 5 interleaved runs per side, in seconds:
    - base 197.3 / 244.4 / 215.4 / 231.1 / 217.5, median 217.5;
    - new 221.1 / 245.3 / 233.8 / 205.5 / 228.0, median 228.0.
    - Paired deltas are +12 %, +0.4 %, +8.5 %, -11 %, +4.8 %: mixed sign. Other lanes' unit tests ran outside the
      heavy lock during these runs.
  - CPU profile, one run per side (217.2 s base, 212.1 s new): `ProgramAbiSession.publish` is 0 s in both.
    `createProgramCodegenContext` costs 0.26 s in all, of which `buildIrUnitInventory` 0.08 s and
    `buildIrPlanningIdentityContext` 0.01 s. `eliminateDeadLayoutAndPlanProgramAbi` grows 0.22 s. The added work is
    about 0.5 s of 212 s.
- **Review verdict: APPROVE** (RV-PR7623, on `f9c032d195`). Its bytes are 2,216/2,220 identical across 555 programs ×
  gc/standalone × IR off/on. The only diffs are 2 namespace-function graphs under IR off, and 0 programs compile only
  on the base.

### Open

- #7650: the two IR-off answer fixes (#2176 ambient-shadowed `let`, #3796 `.call` receiver).
- Not measured: S7's 389-file sample (`sample3.txt` is not on this machine), lodash-es, a byte comparison of
  `tests/equivalence/` sources, and the scoped test262 `language/module-code|import|export` diff. The test262 runner
  compiles with IR on by default, and the IR-on lanes are byte-identical.

## Handover (2026-11-29, lane C8)

Merged as PR #7623 (head `5d5e72e852`). The merge queue first ejected `986fc66bc4` on the import-cycles ratchet:
moving `createProgramCodegenContext` into `context/create-context.ts` added two codegen→ir value edges. `b05d34a0e3`
moved it back into `index.ts` as a module-local function, with the dated `loc-budget-allow` grant above.

Follow-ups from the release review RV-PR7623, not filed as their own ids:

- **Finding 4, cleanup.** Route the direct `options?.experimentalIR` readers that remain through `ctx.irEnabled`:
  `makeIrPlanningAuthority`, `overlayEnabled`, the cutover check, and the module-init readers.
- **Finding 5a, a bug that is also on base.** `Object.keys(N)` on a TypeScript `namespace` returns 0 in all lanes.
- **Finding 5b, a bug that is also on base.** An `export *` namespace that is read through `import * as ns` is a compile
  error with IR on.
- **#7650** (two answer fixes where IR off and IR off + `trackIrOutcomes` disagree) is filed and `ready`.
