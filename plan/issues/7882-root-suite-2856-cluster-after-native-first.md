---
id: 7882
title: "Root suite: the #2856 JS-host claim-split cluster after #6708 native-first (43 failing tests)"
status: ready
created: 2026-12-06
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
task_type: investigation
area: ir, tests
parent: 6708
related: [2856, 6708, 6979, 1472]
assignee: "ttraenkler/T-main-red"
origin: "2026-12-06 root-suite red list (T-main-red2, plan/log/root-suite-red-2026-12-06.tsv): the largest IR cluster whose owner issue is done"
---

# Root suite: the #2856 JS-host claim-split cluster after #6708 native-first

## Problem

Five root test files of #2856 (done 2026-07-21) fail on main. On `b5158cde` (2026-12-06) they fail 43 tests:
async-delay-ir 12, builtins-component 5, calendar-residuals 11, module-bindings 14, shape-attribution 1. That is the
same count as the red list. None of the five files has changed since `51d2f5bd` (2026-08-07), when all of them passed.
Root tests are not gated in CI, so the failures went unnoticed.

Every file compiles with `experimentalIR: true` on the default target, which is the JS environment, not standalone.
The tests pin the JS-host split between legacy and IR claims: which functions the IR claims, which it refuses before
the claim, and legacy-versus-IR equality on raw exports.

## Measurements (2026-12-06)

- **Bisect.** The async-delay pair "IR-emits and settles concurrent calls" was bisected from `51d2f5bd` (passing) to
  `b5158cde`. The first bad commit is `612cea98`, #6708 S6-A, "semanticProviders defaults to native-first;
  host-assisted is the rollback" (2026-10-14).
- **Cluster A/B across that commit** (failing tests, `429e8ffb` → `612cea98`):

  | file | before | after |
  |---|---|---|
  | async-delay-ir | 2 | 10 |
  | builtins-component | 3 | 6 |
  | module-bindings | 10 | 14 |
  | calendar-residuals | 16 | 11 |
  | shape-attribution | 1 | 1 |

  The flip accounts for 16 of the failures. The rest predate it: IR claim growth after August made these tests'
  expectations stale.

## Diagnosis of the two suspected bugs

### (b) "WebAssembly objects are opaque": not a bug

`builtins-component` "matches legacy for bounded literal toFixed and literal replace" reads raw `instance.exports` and
compares them with `toBe`. Under native-first, every JS-target string export returns a WasmGC native string. The same
source through the public adapter, `buildImports` + `instantiateWasm` + `wrapCompiledExports` (`src/runtime.ts`), gives
identical, correct strings for IR and legacy:

| export | IR (wrapped) | legacy (wrapped) | raw export (both) |
|---|---|---|---|
| `fixedOne` | `"10.0"` | `"10.0"` | opaque WasmGC object |
| `fixedSix` | `"0.785398"` | `"0.785398"` | opaque WasmGC object |
| `replaceLiteral` | `"Hi, WebAssembly!"` | `"Hi, WebAssembly!"` | opaque WasmGC object |

A real JS caller goes through the adapter and sees the right value. #6708 S6-A states the contract itself: "Test
harnesses read exports through the compiled JS value adapter for native-first." This test's bare instantiation
predates that contract.

### (c) The `--target standalone` refusal on a JS target: a real gap, shared with standalone

`Math.sin()` and `Math.pow(2)` (calls with fewer arguments than the function takes) fail to compile with "Codegen
error: '__get_builtin' (dynamic-shape object/property operation) is not yet supported in --target standalone (#1472
Phase B)". Node returns `NaN` for both. Compiling a single function shows the failure:

- on the default JS target, through both the IR and legacy;
- on `--target standalone`, the same way.

The call falls back to the dynamic `__get_builtin` import. `refuseStandaloneObjectImport`
(`src/codegen/expressions/late-imports.ts`) refuses that import in every native-first environment, and the JS
environment has been native-first since #6708. The rollback, `semanticProviders: "host-assisted"`, was removed by
#6979. So this is a native-core capability gap: a TS-invalid but valid-JS program that no longer compiles anywhere.
It does not give a wrong answer.

Two defects:

1. **Capability:** a call to a `Math` function with fewer arguments than it takes has no native lowering. The missing
   arguments are `undefined`, so the result is `NaN`. Fixing this changes gc bytes for such programs, so it needs the
   #6708 owner's decision. Not done here.
2. **Diagnostic:** the message names `--target standalone` on a JS target. Rewording it changes only the error string,
   not the bytes. It is left for the owner together with (1).

## (a) Per-test disposition, for the owner to decide

Legend:
- **S**: stale claim-split expectation. The IR now claims more, or something different, and the compile is fine.
- **H**: stale bare-export harness. It needs `wrapCompiledExports`.
- **G**: compile refusal, a native-core capability gap.
- **V**: verify first, a possible real defect.

The proposals are only proposals. Retiring a JS-host test needs the owner's OK. No test is deleted here.

| file | test | first failing assertion | kind | proposal |
|---|---|---|---|---|
| async-delay-ir | IR-emits and settles concurrent calls (optimize=false) | `irCompiledFuncs` lacks `delay__closure_0…`; only `delay` (native Promise-delay lowering) | S | re-baseline to the native lowering |
| async-delay-ir | IR-emits and settles concurrent calls (optimize=true) | same | S | re-baseline |
| async-delay-ir | composes callback, Date, and Promise finalization in one module | `irCompiledFuncs` lacks `stamp`, `delay__closure_0` | S | re-baseline |
| async-delay-ir | IR-emits and settles when source functions reuse the Promise lifted display names | settled value `{}` instead of `444` | V/H | check through the adapter first; H if it then gives 444 |
| async-delay-ir | rejects shadowed setTimeout before IR claim | claim set lacks `setTimeout` | S | re-baseline |
| async-delay-ir | rejects async executor before IR claim | compile error: "host-semantic implementation was removed (#6979) … env::Promise_new" | G | owner: native async executor, or retire |
| async-delay-ir | demotes runtime-helper collision Promise_new | `delay` now claimed | S | retire: JS-host helper-collision demotion |
| async-delay-ir | demotes runtime-helper collision __box_number | same | S | retire |
| async-delay-ir | demotes runtime-helper collision __call_1_f64 | same | S | retire |
| async-delay-ir | keeps the slice preclaim-disabled in standalone | `delay` now claimed in standalone | S | re-baseline: standalone now claims it |
| async-delay-ir | keeps the slice preclaim-disabled in native strings | same, in native strings | S | re-baseline |
| async-delay-ir | does not claim the delay through the disk-backed multi-module overlay | Codegen error: "prepared export-alias descriptor crossed a changed module-export denominator" (`program-abi-export-planning.ts`) | V | check: internal compile error on a multi-module overlay |
| builtins-component | matches legacy for bounded literal toFixed and literal replace | raw export, "WebAssembly objects are opaque" | H | re-baseline through `wrapCompiledExports` (values verified equal above) |
| builtins-component | rejects shadowed Math, wrong arities, and unsafe builtin arguments | `Math.sin()` / `Math.pow(2)` refused (`__get_builtin`) | G | owner: native wrong-arity Math (see (c)) |
| builtins-component | rejects a literal initialized with a non-string local representation | `irPostClaimErrors` has a build error | S/V | inspect the build error; re-baseline if it is a refusal |
| builtins-component | rejects literal replace before claim when the linear planner has no method plan | `false` where `true` expected | S | re-baseline |
| builtins-component | keeps bounded toFixed out of unsupported representation modes | `fixed` now claimed | S | re-baseline |
| calendar-residuals | stores a uniform host-string literal table in the externref vec family | `install` not claimed | S | retire: host-string table (JS-host) |
| calendar-residuals | keeps uniform string arrays on legacy in native strings | post-claim build error | S/V | inspect; re-baseline |
| calendar-residuals | keeps uniform string arrays on legacy in standalone | post-claim build error | S/V | inspect; re-baseline |
| calendar-residuals | keeps uniform string arrays on legacy in WASI | post-claim build error | S/V | inspect; re-baseline |
| calendar-residuals | rejects the unsupported spread string-array shape before claim | post-claim build error | S/V | inspect; re-baseline |
| calendar-residuals | lowers exact ambient Date snapshots through the synthetic host ABI | no `stamp`/`direct` claim | S | retire: host Date ABI (JS-host) |
| calendar-residuals | uses the same host Date snapshot ABI in module init and function bodies | no claims | S | retire |
| calendar-residuals | materializes the host Date ABI for a module-init-only snapshot | no `<module-init>` claim | S | retire |
| calendar-residuals | closes module-init callees when a Date import collision demotes the module | `helper` now claimed | S | retire: JS-host import-collision demotion |
| calendar-residuals | keeps Date snapshots host-free in standalone | `snap` now claimed in standalone | S | re-baseline |
| calendar-residuals | genuinely emits the live single-source Calendar owners with zero postclaim | claim set differs | S | re-baseline |
| module-bindings | shares one slot from a legacy writer to an IR reader | `writer` now claimed | S | re-baseline: there is no legacy writer left |
| module-bindings | admits boolean module consumers while pre-claim rejecting numeric truthiness | `numNot` now claimed | S | re-baseline |
| module-bindings | claims nullable extern module init and strict null checks | `<module-init>` not claimed | S | retire: extern (JS-host) module slots |
| module-bindings | keeps direct extern initialization and simple extern writes claimable | same | S | retire |
| module-bindings | does not treat source declarations named like extern constructors as builtins | `read` now claimed | S | re-baseline |
| module-bindings | keeps exact extern brands claimable at direct and spread call boundaries | `exactBrand` not claimed | S | retire: extern brands |
| module-bindings | rejects unsupported nullable-extern truthiness and loose null checks | `strict` not claimed | S | retire |
| module-bindings | accepts only string-producing scalar module consumers | `boolTemplateBad` now claimed | S | re-baseline |
| module-bindings | keeps module-number toString on legacy with native strings | `stringify` now claimed | S | re-baseline |
| module-bindings | keeps module-number toString on legacy with standalone | same | S | re-baseline |
| module-bindings | keeps module-number toString on legacy with wasi | same | S | re-baseline |
| module-bindings | keeps module-number toString on legacy with strict no-host | same | S | re-baseline |
| module-bindings | keeps builtin Map module storage on legacy with native strings | `<module-init>` now claimed | S | re-baseline |
| module-bindings | assigns an extern module slot from an exact same-file factory | `makeNode` not claimed | S | retire: extern slot |
| shape-attribution | records stable subchecks for every helper and both corpus leaf shapes | detail gained a `«…»` suffix | S | re-baseline: string format |

"Retire" rows test JS-host-only mechanisms: extern slots, the host Date ABI, host-string tables and helper-collision
demotion. Under the standalone-only direction they would be removed, not re-baselined. "Re-baseline" rows still say
something true about the IR claim, so they get updated expectations.

## Implementation Plan

Diagnosis is complete. The next steps depend on the owner's decision:

1. **The owner of #6708 decides each row:** re-baseline, retire, or move to `--target standalone`.
2. **The G rows** become a standalone capability issue: wrong-arity `Math` calls, and an async executor without
   `env::Promise_new`. It changes gc bytes, so it needs the owner.
3. **The V rows** are checked before they are re-baselined: the multi-module overlay compile error, the settled `{}`
   value, and the post-claim build errors. A V row that turns out to be a real defect gets its own issue.
4. **Re-baselines** go in one PR per file. They change only tests, and Node 25 runs each file.

**Acceptance:**
- every row is decided and the five files pass on main;
- no test is deleted without the owner's OK;
- every G or V defect found is filed with its own issue.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-12-06. The open points above are unchanged.
