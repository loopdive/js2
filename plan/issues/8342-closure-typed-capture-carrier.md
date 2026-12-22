---
id: 8342
title: "A closure-typed capture is carried by the source wrapper root on the Prepared standalone path"
status: done
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 3518, 8270]
assignee: "ttraenkler/claude-es5"
---

# A closure-typed capture is carried by the source wrapper root

A function value held in a local (`var join = function (arr) { … }`) has the
IR type `closure<S>`. An inner closure that reads the local captures it in a
field of that type. The Prepared standalone physical plan refused every such
program:

```
wasmgc:standalone physical setup cannot be materialized (1 gap):
closure capture closure needs its actual native carrier owner
```

`planNativeSourceClosureRequirements`
(`src/ir/program/native-source-closure-requirements.ts`, `scalar`) registered
the capture's signature and then reported the gap anyway, because the WasmGC
resource owner (`src/backend/wasmgc/resources/native-source-closures.ts`,
`carrierValue`) had no carrier for a closure-typed capture field. The carrier
exists: every closure SSA value on the Prepared path is typed `(ref $root)`,
the source wrapper root (`nativeSourceClosureValueType`, the closure arm of
`lower-generic.ts`'s value type converter), and the legacy pipeline types the
same capture field through `resolveValType`, which is that root. The root is
issued by the same wrapper reservation that issues the capture shapes.

The first run with the carrier in place exposed a second defect the gap had
hidden. A script's top-level `const f = function (…) {…}` was bound as an SSA
value of the `<module-init>` builder (`lowerVarDecl`'s #1169c arm) although it
has a module home (`$f`, `$f$tdz`): when the initializer is split into chunks
(#7106, a large harness assembly always is), a capture or a call of `f` in a
later chunk read that chunk's own value of the same SSA id. With a
closure-typed capture that is a Wasm validation failure
(`test/harness/nativeFunctionMatcher.js`: `struct.new … expected (ref null
$root), found anyref`); with a call it was already an emission failure on main
(`closure.call callee must be closure/callable IrType, got val
(__module_init_chunk_2)`), and when the id is undefined in the reading chunk,
the middle-end verifier's `use of SSA value 0 before def`.

## Implementation Plan

Measurements (local standalone IR runs: `TEST262_COMPILER_PATH=ir`,
chunk-dynamic runner, quickjs eval engine):

- Cluster X-carrier, 7 files, all `compile_error` with this gap
  (`.tmp/es5/residue-B.jsonl`, 2026-12-21, main ab3684f3e6 plus Session B's
  open PRs): `test/harness/deepEqual-{array,circular,deep,mapset,object,
  primitives}.js` (1 gap each) and `test/harness/nativeFunctionMatcher.js`
  (12 gaps). They are the only ES5 files with this gap. All seven are ES5 on
  main f7a235c5be; PR #8348 (#8270) reclassifies them to ES2015 because the
  included harness files use ES2015 syntax. The gap does not depend on the
  edition.
- Baseline on main f7a235c5be (2026-12-21), target files plus neighbours
  (`test/harness`, 116 files; the ES5 files of `language/function-code`,
  `language/statements/function`, `language/expressions/function` and
  `language/expressions/call`; 590 files in all): see Results.

Structure:

- `src/ir/program/native-source-closure-requirements.ts`, `scalar`: a
  `closure`-typed type registers its signature like a `callable`-typed one,
  in one arm; only in the capture role does it then count as carried. The
  typed front-end does name closure-typed parameters and results (an arrow
  passed to a parameter typed `(v: number) => number` is a `closure`
  parameter of the callee's signature), and the backend declares a signature's
  parameters and results (`signaturePlan`'s `declared`) before the root they
  would need is issued, so those roles keep their gap: a planned refusal, not
  an invariant failure in the resource owner. (Review F1.)
- `src/backend/wasmgc/resources/native-source-closures.ts`: the capture
  struct plan splits into a logical part (`shapePlan(requirements)`: id, key,
  name and the capture `IrType`s, derived before any reservation so the key
  pre-check reads it) and a physical mapping applied after the wrapper
  reservation (`captureCarriers`): a closure-typed capture field is the issued
  root, every other capture kind keeps `carrierValue`. The rule "a closure
  value is `(ref $root)`" lives once, in the exported
  `nativeSourceClosureRootRef`, which `nativeSourceClosureValueType`
  (`program-native-invocation.ts`) calls too. `physicalPlan` becomes
  `signaturePlan` (signatures only); `requireNativeSourceClosureTypes`
  re-derives the capture plan the same way. Reused: `carrierValue`,
  `createClosureCaptureType`, `nativeClosureReservationInventory`. Removed
  duplicates: the two closure/callable arms of `scalar`, the second copy of
  the root rule.
- `src/ir/from-ast.ts`, `lowerVarDecl`: the #1169c arm that binds a `const`
  closure initializer as a local SSA value applies only to a binding without a
  module home. A module-bound `const` closure takes the path a `var` or `let`
  closure already takes: `storeModuleBinding` writes the home and the TDZ flag,
  and the `functionValue` annotation (#7354 Fa, `in: cx.builder`) keeps the
  direct call inside the declaring builder. Another chunk, and every closure,
  reads the home (`laneModuleBinding`, a TDZ-checked `global.get`). Reused: the
  `var`/`let` store; removed: the module-level special case of a `const`
  closure.
- `tests/issue-8342-closure-typed-capture-carrier.test.ts`: the planner
  registers the captured closure's signature and reports no gap, and keeps
  the gap for a closure-typed signature parameter; a script whose
  inner closure calls a captured closure (which captures in turn) runs on the
  Prepared standalone path and computes the right answer, and its wrong twin
  throws; a script whose module-init splits into chunks
  (`planModuleInitChunks` says so) captures and calls a top-level `const`
  closure from a later chunk.

Acceptance:

- The seven files pass under `TEST262_COMPILER_PATH=ir` with
  `--target standalone`; no pass → not-pass in the neighbour set.
- No change outside the Prepared standalone path: the gc target is
  unreachable on main (#8057, `compile` refuses `target: "gc"`), so gc byte
  identity cannot be measured and is not claimed; the ordinary (non-Prepared)
  standalone pipeline stays byte-identical on a probe sample, and the
  Prepared-path differences are confined to programs with a closure-typed
  capture or a top-level `const` closure. An equivalence-gate shard runs as a
  regression check.
- Code quality: one arm for `callable` and `closure` types in `scalar`; the
  backend adds the one capture-field rule next to the existing carrier arms,
  with no second copy of the shape key or struct construction; no new optional
  parameter that one caller passes; every function stays under budget.

## Results

Both fixes are in; the measurements name their artifacts.

- Scoped standalone IR runs of the 590-file set (`TEST262_COMPILER_PATH=ir`,
  `TEST262_TARGET=standalone`, chunk-dynamic runner, quickjs eval engine,
  `COMPILER_POOL_SIZE=2`, this worktree, base main f7a235c5be; result files
  `benchmarks/results/{before,after,after2}-8342-results-*.jsonl`, not
  committed). Baseline, 2026-12-21: 460 pass, 58 compile_error, 31 fail,
  41 compile_timeout. Final run with both fixes, 2026-12-22: 460 pass,
  57 compile_error, 32 fail, 41 compile_timeout; no pass → not-pass and no
  not-pass → pass. The intermediate run with the carrier fix alone (2026-12-21)
  read 486 pass: 27 `propertyhelper`/`verifyProperty` rows went
  compile_timeout → pass and one row pass → compile_timeout
  (`language/statements/function/13.2-17-1.js`, which passes in isolation on
  the same bundles); the final run shows none of these flips, so they are the
  pool's fixed 10 s compile budget (`scripts/compiler-pool.ts`) on a 4-core
  box at load 15–27, not the change.
- The seven targets in the harness runs: the six `deepEqual-*` files are
  compile_timeout before and after (their honest assembly compiles in 36–99 s
  on this loaded box); `nativeFunctionMatcher.js` goes compile_error (the gap)
  → Wasm validation failure with the carrier alone → compile_timeout with both
  fixes (compiled directly without the budget, its honest assembly takes
  9–30 s here, validates, and its module-init runs to completion: a pass);
  `deepEqual-primitives-bigint.js` is a different, pre-existing refusal
  (`unsupported expression kind BigIntLiteral`). Compiling and running
  `deepEqual-array.js`'s honest assembly directly, without the budget, gives a
  valid module whose module-init traps with `unreachable`: the next defect
  behind the gap, out of this issue's scope. Whether the files pass under the
  queue's budget on a CI machine is not measured here.
- `tests/issue-8342-closure-typed-capture-carrier.test.ts`: 3 tests pass.
  Sibling suites (`issue-3518-native-source-closure-requirements`,
  `native-source-callable-contract`, `native-invocation-consumer`,
  `native-realm-source-integration`, `native-object-realm-declarations`,
  `native-builtin-functions`, `native-ref-cell-consumer`,
  `closure-parameter-projections`, `issue-1169c`,
  `issue-3523-module-init-single-pass`, `issue-7354-s-script-var-define-target`,
  `issue-7691`, `issue-4376-module-init-chunking`,
  `issue-1058-module-init-source-order`) pass. One failure in
  `issue-7354-fa-function-values` ("knows a var holds its closure in a source
  that lets the global object escape") fails identically on the base sources.
- Byte identity (review F4): `target: "gc"` throws `needs the JS host mode,
  which left main with #8057` on base and head for all 89 probe programs, so
  the gc lane is not measurable here. The ordinary standalone pipeline is
  byte-identical base vs head on all 89 probes; the Prepared path is identical
  on 70 of 95 probe rows and differs only on programs with a top-level `const`
  closure or a closure-typed capture (reviewer's probe outputs, 2026-12-22).
  Equivalence-gate shard 1/8: 383 passing, 5 failing, all among the baseline's
  22 known failures: a regression check, not a byte-identity proof.
- Second scoped comparison (review F5): 380-row runs, base main 14342e0bf5
  (`test262-standalone-ir-results-20261222-021902.jsonl`, 275 pass) vs head
  1ad11352ed (`test262-standalone-ir-results-20261222-012217.jsonl`, 269
  pass), 17 flipped rows: 10 pass → compile_timeout, 2 compile_timeout → pass,
  2 fail → compile_timeout, 1 compile_timeout → fail, 2 compile_error → pass.
  Honest whole-assembly recompiles of all 17 rows without the pool's 10 s
  budget (2026-12-22, 03:30–04:10, load 15–27): every pass → compile_timeout
  row passes on head (18–61 s compiles); `verifyProperty-configurable-object.js`
  and both `asyncHelpers-asyncTest-*` rows trap `unreachable` on base and
  head alike; `nativeFunctionMatcher.js` compile_error (the gap) → pass (22 s);
  `language/expressions/function/scope-name-var-close.js` compile_error (the
  same gap) → pass (9 s). The scoped counts are the compile budget on a loaded
  box; the change flips no row from pass to not-pass and gains two files.
- Typecheck, lint and format pass; the ratchet gates pass.
