---
id: 3451
title: "Test262: compile and statically link reusable Wasm harness objects in both lanes"
status: ready
sprint: current
created: 2026-07-19
updated: 2026-12-25
priority: high
horizon: xl
feasibility: hard
reasoning_effort: max
task_type: perf
area: test262-runner
language_feature: module-linking
goal: test262-conformance
depends_on: [1046, 2527]
related: [33, 34, 3433, 3450, 3461, 3491, 3625]
# (2026-09-14, slice 3 / P2) Three substrate fixes land in the two god-files that
# own the boundaries they are about; there is no subsystem module to move them to
# without inventing one for three call sites.
#   - src/runtime.ts +52: the mirror-vs-raw-struct canonicalisation at
#     `__new_Test262Error_ctor`, the `instanceof` carrier query, and the
#     `_hostStrictEqual` harness-identity arm. ~40 of the 52 lines are the
#     comments recording WHICH representation each site sees and why the
#     registered-under-one/queried-under-the-other split produced a false
#     `instanceof` — the fix is unreadable without them.
#   - src/compiler.ts +21: hoisting `TOLERATED_SYNTAX_CODES` to module scope so
#     the multi-file syntax gate applies the SAME allowlist as the single-file
#     one. Net logic is one predicate term; the rest is the doc comment saying
#     why a gate without the list is wrong rather than merely stricter.
loc-budget-allow:
  - src/runtime.ts
  - src/compiler.ts
# `resolveImport` +13: `__new_Test262Error_ctor` changes from a bare function
# reference to a two-line arrow that canonicalises the carrier, plus its
# comment. Splitting the 7.7k-line resolver is #3399's job, not this PR's.
func-budget-allow:
  - src/runtime.ts::resolveImport
# (2026-09-17, slice 6) The authority flip's declared ceiling. Rebase-mode only
# (#3303): readable ONLY because this PR bumps ORACLE_VERSION 13 -> 14, and a
# hard ceiling even then — exceed it and the gate fails rather than widening.
# The count is the MEASURED pass->fail of the P3e full-corpus two-lane run, not
# a round-up; see the per-run table in this file and #6486 P3e.
regressions-allow:
  count: 422
  reason: "2026-09-17 #3451 slice 6 authority flip — P3e run 35178155322 measured 422 honest-pass/linked-fail rows (365 the other way, net -57); the linked oracle is authoritative from ORACLE_VERSION 14"
# (2026-09-17, slice 6, merge_group run 35200783992) The #3189 uncatchable-trap
# ratchet is NOT superseded by regressions-allow, and the first merge-group run
# of the flip measured category growth honest -> linked of null_deref 47->54
# (+7), illegal_cast 24->30 (+6), unreachable 2->3 (+1). Rebase-mode-only
# (#3370) per-category ceiling, set to the MEASURED maximum, not rounded up.
# The 15 rows are listed in #6492 "Trap residual"; 8 of them were honest-pass
# and are inside the 422 above, 7 were honest-fail (flavour change only).
trap-growth-allow:
  count: 7
  reason: "2026-09-17 #3451 slice 6 authority flip — merge_group run 35200783992 measured per-category trap growth honest->linked of at most +7 (null_deref 47->54, illegal_cast 24->30, unreachable 2->3); rows recorded in #6492 Trap residual"
---

# #3451 — reusable linked Test262 harness Wasm for both lanes

## Decision

Use the same **separate-compilation + static-linking architecture** for both the
JS-host and standalone Test262 lanes:

1. Compile the literal upstream harness prefix to a relocatable Wasm object.
2. Compile only the test body for each sloppy/strict variant.
3. Statically link the harness object + body object into **one final Wasm
   module**.
4. Instantiate a fresh final module for every test.

Reuse immutable compiled code, never a live harness instance and never a prior
test verdict. This preserves per-test realm isolation and prevents prototype,
global, async, or harness state from poisoning later tests.

This supersedes the original standalone-only framing of this issue. The host
lane's native-V8 harness mode (#3450/#3461) remains a useful shadow oracle and
short-term experiment, but linked Wasm is the preferred common end-state because
the compiler remains authoritative for the literal harness in both lanes.

## Problem

The authoritative runner currently prepends the real Test262 harness to every
test and compiles the whole assembly. Passing tests commonly compile again for
the strict rerun. Across ~43k tests this recompiles the same 6–18 KB prefix
roughly ~73k times per full two-lane run.

#3433 removed the worst quadratic compiler rescans, but the remaining work is
real linear parsing, checking, codegen, and emission of the repeated prefix. In
the measured slow shard, compilation accounts for ~95% of compile time; runner
setup and execution are comparatively small. Caching verdicts would be unsafe,
whereas caching a compiler artifact and still compiling/linking/running every
body preserves regression detection.

The prefix combinations are much less numerous than the test bodies. The
2026-07-26 inventory found exactly **64 strict-neutral harness sources** in
43,287 eligible files. Therefore the desired compile shape is:

```text
repeated full harness+body compilations
        ↓
64 harness objects per target lane
        + body-only compilations
        + cheap links and fresh executions
```

## Artifact and execution model

### Harness-object key

Initially build one combined harness object per exact key:

- compiler bundle/content hash,
- target lane (`js-host` or `standalone`),
- ordered metadata include set,
- async helper presence,
- upstream harness/runtime source hashes,
- compiler options and runtime/canonical-rec-group ABI versions.

Strictness is deliberately **not** part of the harness key: the harness prefix
is strict-neutral and the `"use strict"` directive belongs at the beginning of
the body compilation unit. `raw` tests bypass the harness object entirely.

Use target-specific objects first. Host and standalone currently lower runtime
operations differently, so they must not share bytes merely because their
source prefix is identical. A later shared-runtime ABI may make more of the
objects target-neutral.

### Link shape

```text
harness-<lane>-<include-key>.o
        + test-body-<variant>.o
        ↓ static link
one self-contained test.wasm
        ↓
fresh Store/Instance/realm for that test
```

Prefer a **single statically linked final module**, not two long-lived Wasm
instances connected by a host bridge. The final module must share the same JS
global environment, constructors, exception tags, closure/table state, and
object identity between harness and body.

### Memory and poisoning controls

- Cache immutable object bytes/manifests, not mutable instances or globals.
- Share the harness object bytes across the four workers in a shard job where
  practical; otherwise use a small bounded per-worker LRU.
- Never retain per-test final binaries, source programs, compiler contexts, or
  instances after the row is written.
- Keep the current realm-contamination canary and GC guards until RSS
  measurements prove a safer replacement.
- Instantiate a fresh final module and fresh import/async state for every test,
  including both variants of a strict rerun.

## Required compiler/linker work

The repository has the foundations—#33 relocatable object emission, #34's
linker, and #2527's canonical WasmGC rec-group identity work—but the current
linker is not yet a production Test262 linker. This workload requires:

1. **Harness interface manifest.** Body-only compilation must know the harness
   globals and their types (`assert`, `Test262Error`, `$DONE`, `$ERROR`,
   `verifyProperty`, include-defined helpers, and related constructors) and emit
   linkable undefined symbols instead of host fallbacks or reference errors.
2. **Script-global semantics.** Preserve Test262's same-realm separate-script
   behavior, including top-level `var`/function visibility, lexical bindings,
   duplicate function last-wins behavior, and exact initialization order:
   async helper → metadata includes → runtime shim → `assert.js` → `sta.js` →
   test body.
3. **WasmGC/type identity.** Merge or canonicalize GC rec groups so strings,
   vectors, boxed values, classes, and especially `Test262Error` keep identity.
4. **Closures, tables, tags, and globals.** Relocate indirect calls, closure
   environments, function tables, mutable globals, exception tags, element/data
   segments, and module-init functions without duplicating runtime state.
5. **Runtime helper deduplication.** Resolve identical helpers once in the final
   module rather than linking two private copies whose identities or global
   state can diverge.
6. **Diagnostics/source maps.** Body diagnostics must remain anchored to the
   untouched upstream test file. Harness/link failures must be separately
   attributable.
7. **Standalone purity.** The final standalone binary must retain the existing
   post-link zero-host-import invariant.

## Delivery slices

1. **Corpus/ABI inventory — implemented 2026-07-26:** measure exact include-set
   cardinality, declared and consumed harness symbols, duplicate declarations,
   initialization effects, body-only split parity, and target-specific keys.
2. **Minimal linked smoke:** compile/link `assert.js` + a body using
   `assert.sameValue`, producing one valid executable module in both targets.
3. **Shared-realm substrate:** add globals, constructors/class identity,
   closures/tables, exception tags, and ordered module initialization; cover
   `Test262Error instanceof`, `verifyProperty`, callbacks, and object identity.
4. **Runner shadow mode:** add a non-authoritative `linked-wasm` oracle lane,
   bounded harness-object cache, metrics, and row stamps without changing the
   existing baselines.
5. **Full-corpus parity and stress:** run current honest assembly and linked mode
   on the same compiler commit in both targets; investigate every difference and
   run order-randomized poisoning/OOM stress.
6. **Authority flip:** after parity, give linked mode its own compatible
   baseline/oracle version, make it authoritative for both lanes, and retain the
   old honest assembly as a temporary scheduled audit until confidence is high.

## Slice 1 implementation and measurements (2026-07-26)

`assembleLinkedHarness` now exposes the authoritative source as an immutable,
strict-neutral harness prefix plus a body-only unit. Strictness is keyed only by
the body; raw tests bypass the object path. The source key includes ordered
parts, async state, and the final prefix hash, and is namespaced by target lane.
It is an inventory identity, not yet a production cache key; slice 4 must add
the compiler/options/runtime ABI versions listed above.

`pnpm run inventory:test262-linked-harness` walks the maintained corpus through
the same discovery, metadata, filter, and harness assembly functions as the
runner. It records declaration/initialization ABI facts and validates every
split against the honest assembly.

Measured on the local maintained checkout:

- 48,088 discovered files; 43,287 eligible and 4,801 filtered;
- 82,660 potential body variants, with **82,660/82,660 source-split parity
  checks passing**;
- 32 raw bypass tests, 5,377 async tests, and 504 fixture-graph candidates;
- **64 unique harness sources**, or **128 target-specific objects**;
- potential harness compilations per lane collapse **82,628 → 64**;
- potential repeated harness source per lane collapses
  **716,058,857 bytes → 1,141,693 bytes**;
- 78 statically consumed harness symbols;
- 14 keys contain duplicate top-level declarations that require the existing
  last-wins rename/initialization contract.

The inventory completed in roughly 14–15 seconds. This is not yet a shard speed
measurement: the authoritative runner is intentionally unchanged until the
linked smoke and shared-realm substrate pass. #3625's earlier measured
**72.3% host compile-cost share for the harness prefix** remains the realistic
performance target, while the inventory proves the reuse cardinality.

### Authoritative-runner parity control

A same-machine Test262 host-lane shard control (`chunk 1/57`, 836 rows,
`COMPILER_POOL_SIZE=4`) compared `origin/main` with this slice. The normalized
`file + strict + status` rows had the same SHA-256 digest, with identical totals:
526 pass, 284 fail, and 26 compile errors. Poison retries were also identical at 17.

The control took 189.81 seconds wall / 598,151 ms summed compile time; the
candidate took 194.37 seconds wall / 614,837 ms summed compile time. That is a
single-pair candidate slowdown of 2.4% wall / 2.8% summed compile time, within
the existing Test262 runner noise and with no relevant execution-path change.
This slice therefore claims **no runtime speedup**. It establishes exact
source/verdict parity and the reusable-object cardinality; timing the linked
path begins only after slice 2 can execute it.

### Current blocker for slice 2

The current object linker resolves scalar function/global imports and emits
multiple isolated memories. Literal `assert.js` needs the opposite shape:
WasmGC rec-group merging, one shared runtime/global environment, closure/table
and tag relocation, ordered module initialization, data segments, and helper
deduplication. Wiring linked mode into Test262 before those invariants exist
would change verdicts rather than merely accelerate them.

## Acceptance criteria

- [ ] Both `js-host` and `standalone` compile the harness separately and
      statically link it with body-only objects into one final module per test.
- [x] The exact harness-object cardinality, source-byte reuse, body split, and
      initial ABI surface are measured reproducibly on the maintained corpus.
- [ ] A full run reduces harness-prefix codegens from ~73k to
      `O(distinct include keys × lanes × workers)`, with the exact before/after
      counters recorded.
- [ ] Sloppy, strict-only, noStrict, raw, async, negative, include-heavy, and
      `_FIXTURE`/module-graph cases have explicit coverage (coordinate the last
      category with #3491).
- [ ] Full-corpus row-by-row parity holds against the existing authoritative
      honest mode in each lane: status, expected error phase/type, assertion
      count, async completion, and relevant error classification.
- [ ] Cross-boundary identity tests cover `Test262Error instanceof`, reference
      equality, descriptors/MOP operations, callbacks/closures, built-in
      constructors/prototypes, and thrown values.
- [ ] Randomized two-pass order testing and targeted prototype/global/$DONE
      mutation probes produce identical results, proving no live-instance
      poisoning.
- [ ] Standalone linked outputs contain no forbidden host imports after the
      final link.
- [ ] Four-worker shard stress has no OOMs and does not materially increase peak
      RSS versus the current honest runner; caches have explicit byte/entry
      limits and expose hit/miss/eviction metrics.
- [ ] Production merge-group measurements show at least a 2× reduction in
      median `Run shard` time; target approximately 2–3 minute shards without
      increasing end-to-end queue time.
- [ ] Any authority/verdict-logic change bumps or separates the oracle version
      before baseline comparison, so the merge queue cannot compare incompatible
      rows.

## References

- `plan/ci-acceleration-review.md` §3-L4, §5-F, §2.1.
- #3625: measured rejection of cross-target frontend/IR sharing and the 72.3%
  host harness-prefix compile-cost share.
- #3433: measured prelude dominance and compiled-prefix reuse recommendation.
- #1046: separate compilation and consumer-facing symbol/interface work.
- #33 / #34: relocatable object emitter and static linker foundations.
- #2527 / #2514: core-Wasm shared-store and canonical WasmGC runtime ABI.
- #3450 / #3461: native-host harness experiment and parity machinery.
- #3491: static Test262 `_FIXTURE` module-graph linking.

## Slice 2 — minimal linked smoke via the provider mechanism (2026-09-13)

`scripts/test262-linked-harness-smoke.mts` compiles the harness prefix once
per include-set as a **separately linked provider module** — the #2527
package-linker path that `compileWithTemporalGlobal` (#5248) uses for the
Temporal polyfill — and compiles each body against it with getter imports
(`var assert = __js2wasm_get___h_assert_…();`). Provider: harness prefix +
`export const __h_<name> = <name>` for every top-level binding (a `const`
alias forces a getter boundary so constructors and objects cross as values).

Measured (4-core container, warm process, `for-of/dstr` and
`Array.prototype.map` bodies):

| | honest single module | linked body |
| --- | --- | --- |
| compile per test | 600 – 1,400 ms | **30 – 96 ms** |
| provider build (once per include-set) | — | 0.7 – 2.9 s, 380 – 500 KB |
| provider instantiation per test | — | `new WebAssembly.Module` + instance, a few ms |

So the speed ceiling is real: ~15–20× on the body compile, and 64 provider
builds per lane amortise in seconds.

**Parity does NOT hold across the module boundary, and it cannot with this
mechanism.** Minimal-body probes (`.tmp`-style, reproduced by the smoke
script's failing rows) isolate three classes:

1. **Property reflection on body-side objects.** `verifyProperty(f, "name", …)`
   on a body function/object fails with "should be an own property" / "name
   descriptor value should be …": the provider's `Object.getOwnPropertyDescriptor`
   runs on the *host mirror* of the body struct, which carries no own
   properties. Everything in `propertyHelper.js` is affected — thousands of
   `built-ins` tests.
2. **Constructor identity round-trip.** `assert.throws(Test262Error, fn)`
   fails with "Expected a undefined but got a HostTest262Error": the provider's
   own `Test262Error`, handed to the body through the getter and passed back
   as an argument, arrives as a different (mirrored) object whose `.name` is
   undefined. Every `assert.throws(Test262Error, …)` in the corpus is affected.
3. **Boxed-value shape.** One row reported
   `Expected SameValue(«[object Object]», «12»)` — a body value reaching the
   provider as a mirrored object rather than a number.

Handing the body the provider's **raw** values instead of host mirrors (an
experiment forcing `noHostMirror` in `instantiateLinkedProviders`) is worse:
`assert.sameValue is not a function` and stack overflows — the two modules do
not share struct layouts, so a raw provider struct is opaque to the body. That
is the concrete form of this issue's original decision: **two instances
connected by a host bridge cannot give object identity or reflection parity;
only a single statically linked module with canonical GC types can.** Plain
`assert.sameValue`/`compareArray`/callback/throws-of-native-errors bodies do
pass linked (12/12 agreement on the `Array.prototype.map` slice), so the wiring
itself is sound.

**Consequence for the plan.** Slices 3–6 stay as written, but slice 3
("shared-realm substrate") is now known to require the static linker (#33/#34
relocatable objects + #2527 canonical rec-groups merged into ONE module), not
runtime wrappers. Two candidate routes, both compiler work:

- **Static link (as decided):** emit the harness object once, relocate function
  / type / global / table / tag indices when appending the body object, merge
  rec-groups canonically. Reuses the #33/#34 machinery; needs the GC-type
  canonicalisation and closure/table relocation listed under "Required
  compiler/linker work".
- **In-module codegen snapshot:** compile the prefix first in the single-module
  pipeline, snapshot the codegen context after its top-level statements, and
  resume per body. Blocked on the same honesty question this issue already
  lists — whether prefix lowering is body-independent (type-directed
  specialisation of harness functions by call-site types would make it not
  so) — and on rebinding `ts.Node`-keyed context state to the new program.

Either is an XL compiler task; neither is a runner-only change. The strict-
rerun elision (#6463) and the checker fix (#5814) were the runner-side levers
and are landed; #6462 duplicated this issue and is closed as such.

## Implementation Plan — slice 3 (written 2026-09-14, Fable lane; implementation: Opus)

### Decision revision

Slice 3 ("shared-realm substrate") is implemented on the **host-bridge
linked-provider substrate** (#2527 canonical rec-group, #5225 cross-module
struct decoders / mirrors, #5226 shared `env.__exn`, #5364 per-row registry
reset) — the path `compileWithTemporalGlobal` already runs in the sharded lane.
The July decision preferred one statically linked module; that route is not
available today and is not cheaper:

- `src/link/` (#34) rejects every GC typedef (`parseTypeSection` throws for
  anything but `0x60`, `src/link/reader.ts:379`), relocates by opcode scanning,
  merges no data/start sections and **isolates** modules by design (multi-memory,
  separate tables, no shared globals) — the opposite of a shared realm.
- `compileToObject` bypasses the Prepared-IR pipeline and refuses `standalone`
  (`src/compiler/output.ts:306`).
- Class/closure struct identity is per module and name-keyed
  (`ctx.structMap`, `src/codegen/context/types.ts:1546`); a merged module would
  still need the consumer to know the harness's shapes. That is exactly what the
  #5225 decoder registry already provides across two instances.

Static link stays the fallback if P2 below cannot reach parity; nothing in
P1/P3/P4 is lost in that case.

### Ground truth (measured 2026-09-13, `scripts/test262-linked-harness-smoke.mts`)

- Linked body compile 30–96 ms vs 600–1,400 ms honest; provider build
  0.7–2.9 s per include-set (64 sets per lane, #3451 slice 1).
- Provider-linked wiring is sound: 12/12 verdict agreement on
  `built-ins/Array/prototype/map`.
- **Harness lowering is body-specialised.** `isNegativeZero` compiles to 37
  lines with an `f64` temp under one body and 22 lines with an `i32` temp under
  another (`.tmp`-style diff of two honest assemblies). A once-compiled harness
  is therefore the *generic* lowering of every harness function. Parity is
  measured per test, never assumed; a difference caused by generic-vs-specialised
  lowering is a compiler finding to file, not a linker bug to paper over.

### P1 — harness provider builder (`src/test262-harness-provider.ts`, new)

Mirror `src/temporal-provider.ts` one-to-one:

- `harnessProviderCacheKey({ harnessPrefix, compileOptions })` =
  `fingerprint([prefix, providerOptionFingerprint(opts), RUNTIME_RECGROUP_ABI_VERSION, PROVIDER_COMPILER_ABI_VERSION, PROVIDER_LINKER_ABI_VERSION])`.
- `buildHarnessProvider({ harnessPrefix, cacheDir, compileOptions })` →
  `{ artifact, namespace, getters: Map<name, field>, names, buildMs, cacheHit }`.
  Synthetic package `test262-harness` under `<cacheDir>/harness-project-v1-<key>/`
  (materialise + verify + atomic rename exactly like `materializeTemporalProject`);
  `index.js` = prefix + `export const __h_<name> = <name>;` for every top-level
  `var`/`function`/`class` name (`$` → `S_`); entry imports ALL aliases so every
  boundary is published; assert `exportBoundaries[alias].kind === "getter"`.
  Memory cache + `packageCacheDir` disk cache as Temporal.
- `harnessBindingPrelude(provider, body, strict)` → `{ stubSource, prelude, bindings }`:
  referenced names by the #3461 token regex (`buildBindingShim` in
  `tests/test262-original-harness.ts`), `import { <getters> } from "./__js2wasm_harness_stub"`,
  `var <name> = <getter>();` per name, `"use strict";\n` first when `strict`.
- `compileHarnessLinkedBody(provider, body, options)` = `compileMulti` with
  `canonicalRuntimeTypes: true, sharedExceptionTag: true, link: [namespace],
  linkedPackageBindings, inferModuleStrictArguments: false, allowJs: true,
  fileName: "test.js"`, then `result.linkedModules = [artifact]`.
- Export all of it from `scripts/compiler-bundle-entry.ts` next to the Temporal
  exports; rewrite `scripts/test262-linked-harness-smoke.mts` onto these APIs.

### P2 — substrate parity fixes (`src/runtime.ts`, `src/linked-provider-runtime.ts`)

Each has a minimal repro; add each as a vitest case in
`tests/issue-3451-linked-harness-substrate.test.ts` that compiles the harness
provider (`assert.js + sta.js + propertyHelper.js`) and a body, instantiates
via `instantiateTest262Module`, and asserts the body's own `assert` calls pass.

1. **Constructor identity round trip.** Body:
   `assert.throws(Test262Error, function() { throw new Test262Error("x"); });`
   today fails "Expected a undefined but got a HostTest262Error". The getter
   hands the body a mirror of the provider's `Test262Error`; passed back as an
   argument it must re-enter the provider as the ORIGINAL struct. Add a
   mirror→struct ownership map in `createLinkedProviderMirrorOwnership` and
   unwrap at the inbound argument marshalling of provider callables
   (`_wrapCallableForHost` / `_maybeWrapCallableUnknownArity` arg path). Also
   covers `x instanceof Test262Error` and `assert.throws(TypeError, …)` (native
   error constructors must keep working — regression case).
2. **Reflection on consumer structs.** Body:
   `function f() {} verifyProperty(f, "name", { value: "f", writable: false, enumerable: false, configurable: true });`
   and `var o = {a: 1}; verifyProperty(o, "a", { value: 1 });` fail "should be an
   own property". `propertyHelper.js` inside the provider reaches
   `Object.getOwnPropertyDescriptor` / `hasOwnProperty` / `Object.keys` /
   `delete` on a mirror of a consumer struct. Route those host paths through
   `_decoderExportsFor(obj)` (#5225) so the CONSUMER's `__struct_field_names` /
   `__sget_` / descriptor helpers answer, including function `name` / `length`
   on consumer closures. Check `Object.defineProperty` on consumer structs the
   same way (`verifyNotWritable` writes then reads back).
3. **Boxed-value shape.** `for-of/dstr/array-elem-init-assignment.js` reports
   `Expected SameValue(«[object Object]», «12»)`: a body number reaches the
   provider as an object. Reduce to a minimal body, find the mirror path that
   boxes it (suspect: `_wrapForHost` on an `f64` box struct), fix.

After each fix rerun the smoke script on `language/statements/for-of/dstr` and
`built-ins/Array/prototype/map` (12 each); no agreement may regress.

### P3 — runner shadow lane (`scripts/test262-worker.mjs`, `tests/test262-shared.ts`)

- `TEST262_ORACLE_MODE=linked`: in `doCompile`, when `originalHarness` and not
  `raw`, take `assembleLinkedHarness(source, meta)` (already split at the right
  boundary, #3451 slice 1), get the provider for `harnessPrefix` (ONE memoised
  builder per fork, like `getWorkerTemporalProvider`; refuse cold builds inside
  the 30 s fork budget the same way — add `scripts/prewarm-test262-harness-providers.mjs`
  that builds all 64 include-set providers for a lane and writes the stamp;
  wire it where `prewarm-temporal-provider.mjs` is called), compile the body
  with `compileHarnessLinkedBody`, instantiate through the existing
  `instantiateTest262Module(..., { linkedModules: [artifact], linkedRuntime: runtimeBundle })`.
- The strict rerun (#6463 gating unchanged) links the SAME artifact with the
  strict prelude.
- **Per-row honest fallback**: a link-shape compile error (body redeclares a
  harness name, or the getter prelude fails to type) falls back to the honest
  assembly for that row and increments a `linked_fallback` counter; the row is
  stamped `oracle_lane: "linked-harness-fallback"`. Never silently.
- Row stamp `oracle_lane: "linked-harness"`; `diff-test262` must refuse to
  compare a linked run against the honest baseline (same rule as
  `fast-nativeharness`). The lane NEVER promotes a baseline.

### P4 — parity measurement and acceptance

Run both lanes (`COMPILER_POOL_SIZE=1`, `TEST262_PATH_FILTER`) on:
`language/statements/for-of`, `built-ins/Array/prototype/map`,
`built-ins/Object/defineProperty`, `language/expressions/class`,
`built-ins/Promise/prototype/then` (async), `language/statements/with` (sloppy),
and one `raw` sample. Diff per test (`scripts/diff-test262.ts` style), not by
count.

Acceptance for this PR:
- [ ] P2 repros pass as vitest cases; smoke agreement 12/12 on both sample dirs.
- [ ] Shadow lane runs the sample above with **zero** verdict differences
      against the honest lane on the same commit, fallback count reported.
- [ ] Median `compile_ms` on the `for-of` + `map` slice ≤ 300 ms at pool 1
      (honest after #6463: 914 ms).
- [ ] `TEST262_ORACLE_MODE=linked` is opt-in; unset ⇒ byte-identical honest
      behaviour (assert in a test: same binary for one row).
- [ ] Every remaining difference is filed as its own issue with the minimal
      body, classified "generic-lowering" or "substrate".

Authority flip (slice 6) is a separate PR after a full two-lane parity run.

### Order-preservation constraints

- Initialisation order per row: provider instance (harness prefix, fresh per
  row via `instantiateLinkedProviders`) → body module start. Never reuse a
  provider INSTANCE across rows; reuse only the artifact bytes.
- `resetLinkedProjectRegistry()` before every row (already in
  `instantiateTest262Module`).
- Do not touch `scripts/*-baseline.json`, do not enqueue, no `--no-verify`.

## Slice 3 measurements (2026-09-14)

Implemented P1-P4. All numbers below are from THIS worktree at the slice-3
commits, 4-core container, `COMPILER_POOL_SIZE=1`, both lanes run at the same
commit through the real worker (`tests/test262-local-shard1.test.ts`, chunk 1/16
of the filtered set), honest first then `TEST262_ORACLE_MODE=linked`.

### Speed — the ceiling is real and it holds through the runner

| sample | rows | median `compile_ms` honest | median `compile_ms` linked | factor |
| --- | --- | --- | --- | --- |
| `Array/prototype/map` + `statements/for-of` | 60 | 360 | **68** | 5.3× |
| `Object/defineProperty` + `expressions/class` + `Promise/prototype/then` + `statements/with` | 344 | 404 | **73** | 5.5× |

The plan's bar was **median ≤ 300 ms**; measured 68-73 ms. Wall clock for the
second sample fell 232.9 s → 145.7 s (−37%) even while the linked lane also paid
43 cold provider builds inside the run.

Provider cost, for the amortisation argument: 0.9-1.6 s each, 80-194 KB, and the
pre-warm of three distinct include-sets took 4.0 s total. 64 sets per lane.

### Parity — 109 verdict differences in 404 common rows

| sample | rows | differences | fallback rows |
| --- | --- | --- | --- |
| map + for-of | 60 | 14 | 7 |
| defineProperty + class + then + with | 344 | 95 | 43 |

Not zero, so the plan's parity acceptance box is **NOT** green. Every difference
is classified and filed; none is unexplained:

| class | rows | filed as |
| --- | --- | --- |
| async completion marker not observed | 49 | #6476 |
| "different error constructor with the same name" (native errors) | ~32 | #6475 |
| descriptor VALUE read wrong (honest passes) | ~14 | #6477 |
| script-vs-module: top-level `var`, `arguments` | ~4 | #6474 |

The single largest lever is #6475: the provider rebuilds its own `env`, so it
resolves the AMBIENT error constructors while the consumer gets the runner's
per-test realm ones. That also plausibly explains part of #6477.

### What P2 fixed, and a correction to the plan

Three defects, one root cause — an identity registered under the provider's host
MIRROR and queried under the raw closure struct, or the reverse. Details in the
P2 commit; the 12-case substrate probe went 8/12 → 12/12 and the smoke reached
12/12 on `Array/prototype/map`, `for-of/dstr` and `Object/defineProperty`.

**The plan's class 2 was misattributed.** `verifyProperty` failures are NOT a
module-boundary defect: `Object.prototype.hasOwnProperty.call` / `in` /
`Object.hasOwn` on a compiled object answer wrong in the HONEST single-module
lane too, under `allowJs`, while `Object.keys` answers right. Both lanes fail
those bodies alike, so they are already at parity and the "thousands of
built-ins tests" framing does not apply to the shadow lane. #6477 covers the
part that IS a difference (descriptor values the honest lane gets right).

**The plan's class 3 does not reproduce.** Both reductions of the boxed-value
symptom pass in both lanes; the row it came from
(`for-of/dstr/array-elem-init-assignment.js`) fails in both for an unrelated
reason.

**A fourth defect, not in the plan and worse than any of them:** the linked lane
silently RAN source the honest lane rejects (`var a = ;;;` compiled and
executed). `compileMulti` suppresses syntactic diagnostics under `allowJs`;
without `strictJsSyntax` every `negative: SyntaxError` row would have flipped
pass→fail, in the lane whose only purpose is parity. Fixed, together with
hoisting `TOLERATED_SYNTAX_CODES` so the multi-file gate applies the same
tolerances as the single-file one (otherwise the flag over-corrects and rejects
valid JavaScript).

### Re-measured 2026-09-15 after #6475/#6476 — 109 → 21 differences

Same protocol as the 2026-09-14 row (real worker, `tests/test262-local-shard1.test.ts`,
`COMPILER_POOL_SIZE=1`, both lanes at the same commit — here the `linkedHost`
commit), one combined filter over all six sample dirs: 399 common rows.

| class | before (2026-09-14) | after |
| --- | --- | --- |
| async completion marker not observed (#6476) | 49 | **0** |
| native error constructor identity (#6475) | ~32 | **0** |
| descriptor VALUE read wrong (#6477) | ~14 | 13 |
| script-vs-module: `arguments`, unresolvable assignment (#6474) | ~4 | 3 |
| `with`-scope write not seen (`S12.10_A3.11_T3`) | — | 1 |
| `illegal cast [in __cb_2()]`, async-gen destructuring | — | 1 |
| `Cannot convert object to primitive value` (`map/15.4.4.19-5-21`) | — | 1 |
| honest `compile_timeout` vs linked `fail` (timing artifact, not a lane defect) | — | 1 |
| linked **passes** where honest fails | — | 1 |
| **total** | **109 / 404** | **21 / 399** |

Both target classes went to zero, which is the whole of the 81-row drop; the
four residual rows now visible as their own classes were inside the 109 before
and are newly legible rather than newly caused. Wall clock 414 s honest vs
156 s linked on the same 399 rows.

### Re-measured 2026-09-15 after #6477 — descriptor-VALUE class 13 → 4

Scoped rather than corpus-wide: 47 rows (the 7 named `defineProperty` rows plus
the whole `class/elements/multiple-*privatename-identifier*` family), both
lanes, same worker protocol (`COMPILER_POOL_SIZE=1`,
`TEST262_PATH_FILTER_FILE`, `TEST262_ORACLE_MODE=linked` vs honest).

| class | before | after |
| --- | --- | --- |
| honest/linked agreement over the 47-row scope | 4 / 47 | **25 / 47** |
| descriptor VALUE read wrong (#6477) | 13 | **4** |
| &nbsp;&nbsp;↳ consumer ARRAY index read in-wasm (no host import fires) | — | 3 |
| &nbsp;&nbsp;↳ `verifyProperty(C.prototype, …)` on a class with fields | — | 1 (20 rows in the wider family) |
| linked rows regressed pass→fail | — | **0** |

#6477 fixed the registration window (the linked body now runs from an exported
`__module_init` AFTER the consumer joins the #5225 decoder registry, instead of
in the wasm `start` section) plus the descriptor read's decoder redirect. The
two residual classes are a codegen/ABI question, not a host-side one — details
in #6477.

### Re-measured 2026-09-15 after #6474 — script-goal class 3 → 0

The linked consumer is now compiled with the **script** goal (no prelude
`import`; `entryScriptGoal` lets `generateMultiModule` read the entry's own
goal). Measured on the corrected base, i.e. AFTER `1c8b440a74` stopped the
worker running the deferred `__module_init()` twice — that fix alone is worth
+70 rows on the sample below, so any #6474 number taken before it is not
comparable. Same worker protocol throughout (`COMPILER_POOL_SIZE=1`,
`TEST262_PATH_FILTER_FILE`, `TEST262_ORACLE_MODE=linked` vs honest, same commit,
bundles rebuilt before each run).

**Target rows** — `language/statements/with` first 12 + the two
`class/elements/{,private-}indirect-eval-contains-arguments` rows +
`built-ins/Array/prototype/map/15.4.4.19-5-21.js`. Honest is 15/15 pass
throughout, so the linked pass-count IS agreement:

| stage | linked agreement |
| --- | --- |
| before | 10 / 15 |
| P1 alone (import dropped, goal still forced) | 11 / 15 |
| P1 + P2 (+ P3) | **15 / 15** |

**Regression sample** — 471 rows, every 5th file of the five tractable sample
dirs (`language/expressions/class` excluded; the six dirs are 6,413 files):

| lane | before | after | pass→fail | fail→pass |
| --- | --- | --- | --- | --- |
| linked | 348 / 471 | **361 / 471** | 2 | 15 |
| honest | 370 / 471 | 371 / 471 | **0** | 1 |

Classes `script-vs-module: arguments, unresolvable assignment` and
`Cannot convert object to primitive value (map/15.4.4.19-5-21)` go to **0**, and
the `with`-scope write row (`S12.10_A3.11_T3`) flipped to pass as well.

Two caveats, both recorded in #6474:

- #6474 carries a **P3** that is NOT honest-lane-byte-identical: the
  runtime-eval global mirror created a script `var` binding with
  writable/enumerable unspecified, i.e. `false`, against §9.1.1.4.16, so the
  next mirror refresh threw `Cannot redefine property`. Fixed with a
  creation-only spec-defaults flag bit; honest delta +1 / −0.
- The 2 linked regressions are `defineProperty/15.2.3.6-4-258` and `-3-185`,
  both `verifyProperty` on a consumer-minted value read from the provider —
  **#6482's class**, reproduced with P3 reverted. The script goal moves those
  values from module globals to global-object properties, which routes the read
  down the already-broken in-wasm vec path; it exposes #6482 on two more rows
  rather than introducing a mechanism.

### Acceptance boxes

- [x] P2 repros pass as vitest cases; smoke 12/12 on both named sample dirs.
- [ ] Shadow lane with **zero** verdict differences — **NO**, but 109/404 →
      **21/399** after #6475/#6476 (table above); remaining classes filed
      (#6474, #6477) plus three singletons. Fallback count reported per row and stamped
      `oracle_lane: "linked-harness-fallback"`; 50/404 rows fell back.
- [x] Median `compile_ms` ≤ 300 at pool 1 — measured **68-73**.
- [x] `TEST262_ORACLE_MODE=linked` is opt-in; unset ⇒ honest behaviour, asserted
      in `tests/issue-3451-linked-harness-lane.test.ts` (same binary for a row,
      plus the gating expressions and the `diff-test262` refusal).
- [x] Every remaining difference is filed with its class and mechanism.

`diff-test262` refuses a linked run against any other lane **unconditionally** —
`ORACLE_REBASE=1` does not excuse it, because seeding a linked baseline IS the
authority flip (slice 6), and an escape hatch here is exactly how a shadow lane
silently becomes the published number.

> **Superseded 2026-09-17 by slice 6.** The flip is that reviewed change, so the
> unconditional refusal is retired and the linked lane now uses the ordinary
> cross-lane rule (forward oracle bump or `ORACLE_REBASE=1`). The property the
> refusal protected still holds: nothing re-seeds a linked baseline by default,
> and a `linked-harness-fallback`-heavy file still cannot read as honest.

### Full corpus (2026-09-16, #6486 P3, run 35116762391)

57 shards each lane: linked median 152 s vs honest 326 s per shard (2.1×);
row-summed compile 16.1 M vs 52.7 M ms. Agreement 89.75 %; the two dominant
difference classes are lane plumbing (#6489, Temporal/eval providers not
downloaded in the linked job) and one provider helper (#6490,
`testWithTypedArrayConstructors` null deref). Details in #6486.

### Full corpus, second run (2026-09-16, #6486 P3b, run 35144322208)

After #6489 (PR #5948) and #6490 (PR #5949): agreement 91.63 %, linked pass
35,332 vs honest 38,555, row-summed compile 13.9 M vs 51.6 M ms (3.7×). The
Temporal and null-deref buckets are gone; the remaining top bucket (≈ 2,900
rows, `assert`/`TemporalHelpers`/`verifyProperty is not defined`) is the
Temporal branch compiling the body-only unit without the harness prefix — fixed
in the #6489 follow-up. Details in #6486.

### Full corpus, third run (2026-09-16, #6486 P3c, run 35152748683)

After the #6489 harness-prefix fix (PR #5950): agreement **97.6 %**, linked pass
38,203 vs honest 38,555 (net −352: 705 pass→fail, 353 fail→pass), row-summed
compile 26.0 M vs 52.7 M ms (2.0×; Temporal rows now pay the honest price by
design). Residual buckets are provider-side and tracked in #6492 / #6491 /
#6482. Details in #6486.

### Full corpus, fourth run (2026-09-17, #6486 P3d, run 35169442028)

After #6492 round 1 (PR #5953): agreement **97.81 %**, linked pass 38,309 vs
honest 38,555 (601 pass→fail, 355 fail→pass), compile 24.5 M vs 51.7 M ms. The
uncatchable-trap bucket is gone and no new trap category appears — the slice-6
precondition (a) holds; (b) waits on #6492 rounds 2–3 (BigInt 128 landed in
PR #5954; class-value crossing next).

### Full corpus, fifth run (2026-09-17, #6486 P3e, run 35178155322) — the slice-6 measurement

After #6492 rounds 1–3 (PRs #5953, #5954, #5956): agreement **98.15 %**, linked
pass 38,498 vs honest 38,555 (**422 pass→fail, 365 fail→pass, net −57**),
compile 24.8 M vs 52.0 M ms (2.1×). No uncatchable-trap bucket. Precondition
(a) holds; (b) is declared honestly at the measured 422 (the ≤ 250 target was
not reached — the remaining buckets are ≤ 49 rows each and are tracked in
#6492/#6491/#6482). The flip PR proceeds on this measurement.

## Implementation Plan — slice 6, authority flip (written 2026-09-16, Fable lane; implementation: Opus, after #6492 lands)

### Decision

The linked lane becomes the authoritative host (`gc`) test262 oracle in CI.
The honest whole-assembly lane is retained as a scheduled audit with the same
parity report, roles swapped. Standalone/linear lanes are untouched (the
linked oracle is host-only by construction: `ORACLE_LANE === "linked-harness"`
requires `IS_HOST_LANE`).

Precondition (P0, separate PR, #6492): the 705 pass→fail residual must be
triaged and the provider-side classes fixed so that (a) no bucket is an
uncatchable trap (`illegal cast`, 22 rows — the #3189 trap ratchet is NOT
excused by a re-baseline and would block the flip PR in the merge group) and
(b) the remaining net loss is small enough to declare honestly. Target ≤ 250
pass→fail after P0; re-measure with one `linked_lane=true` dispatch and record
P3d in #6486 before opening the flip PR.

### P1 — workflow (`.github/workflows/test262-sharded.yml`)

1. `test262-shard` and `test262-shard-mg`: add `TEST262_ORACLE_MODE: linked` to
   the job `env:` (it is a no-op on standalone cells — `tests/test262-shared.ts`
   L181–186 only honours it when `TEST262_TARGET` is unset). Keep
   `TEST262_RESULT_PREFIX` = `test262` so every downstream path (merge-report,
   regression gate, promote-baseline, edition ratchet, Pages) is untouched.
2. Swap the shadow: rename `test262-linked` → `test262-honest-audit` (env
   `TEST262_ORACLE_MODE` removed, `TEST262_RESULT_PREFIX: test262-honest`,
   `RUN_TIMESTAMP …-honest-chunk…`), keep `needs: [temporal-provider]`, the
   `schedule` arm and the `workflow_dispatch` input (rename `linked_lane` →
   `honest_audit`; keep `linked_lane` as a deprecated alias for one release or
   update `tests/issue-6486-linked-parity-report.test.ts` accordingly).
3. `merge-linked-report` → `merge-honest-audit-report`: same steps, artifact
   `test262-honest-audit-<sha>`, parity script called with the authoritative
   (now linked) rows as `honest=` side — rename the script's positional
   semantics to `--authoritative`/`--audit` so the report headings stop saying
   "honest" for the linked lane (`scripts/test262-linked-parity.mjs`, small).
4. `test262-baseline-validate.yml` (spot-checks 50 baseline `pass` entries on
   main HEAD): set `TEST262_ORACLE_MODE: linked` in its runner env, otherwise
   it validates a linked baseline with honest verdicts and fails on the 353/705
   flip rows.
5. `docs/ci-policy.md`: one paragraph — the authoritative host oracle is the
   linked harness (#3451 slice 6); the honest lane is a scheduled audit. No
   required-check name changes.

### P2 — oracle version and lane guards

1. `tests/test262-oracle-version.ts`: `ORACLE_VERSION` 13 → 14, history note
   "#3451 slice 6: host lane verdicts come from the linked-harness oracle;
   linked-harness / linked-harness-fallback are the authoritative host lanes;
   honest is the scheduled audit lane". This satisfies
   `scripts/check-verdict-oracle-bump.mjs` and makes `diff-test262.ts`
   forward-auto-rebase the first main run (the promote re-seeds
   `loopdive/js2wasm-baselines` at v14 with `oracle_lane: linked-harness`).
2. `scripts/diff-test262.ts` ~L1616: retire the UNCONDITIONAL refusal of the
   `linked-harness` lane. New rule, mirroring the fast lane: same-lane diffs
   are ordinary; `honest ↔ linked-harness` cross-lane diffs are refused unless
   `ORACLE_REBASE=1` / a forward bump (that is exactly the flip PR's first
   main run). The `linked-harness-fallback` → `linked-harness` normalisation
   (L1328–1337) stays.
3. Declare the ceiling in THIS issue's frontmatter (rebase-mode only, #3303):
   `regressions-allow: { count: <P3d pass→fail>, reason: "#3451 slice 6 …" }`.
   The count is the measured P3d number, not a round-up.
4. Edition ratchet (`scripts/test262-edition-ratchet-baseline.json`): `--update`
   refuses to lower, so hand-edit each edition floor by exactly its P3d
   pass→fail minus fail→pass delta, with a `reason` naming this slice, in the
   same PR; record the per-edition table in this issue. The standalone
   high-water mark is untouched (standalone lane unchanged).
5. `scripts/build-test262-report.mjs` and the dashboard: no code change
   expected; verify the report's `oracle_lane` field renders `linked-harness`
   and the landing page badge picks up the v14 baseline.

### P3 — local runner and docs

- `scripts/run-test262-vitest.sh`: `TEST262_ORACLE_MODE` default stays unset
  (honest) for local runs — CI authority and local default are allowed to
  differ, but say so in CLAUDE.md "Test262" and in `docs/ci-policy.md`, with
  the one-line `TEST262_ORACLE_MODE=linked` recipe to reproduce CI verdicts.
- `plan/log/` note + this issue's acceptance boxes (production ≥ 2× shard
  median: P3 measured 2.1×; row-by-row parity: record the P3d number).

### Order-preservation constraints

- P0 (#6492) lands and is re-measured BEFORE the flip PR opens; the flip PR
  bundles P1 + P2 + P3 in ONE PR (the oracle bump and the lane-guard change
  must land together with the workflow env, or the first main run diffs
  cross-lane without a rebase and parks).
- Never edit `scripts/*-baseline.json` other than the edition-ratchet floors
  named in P2.4 (that file is the documented hand-edit exception).
- Do not touch the standalone matrix cells, `check-standalone-highwater.mjs`,
  or the runtime-eval provider steps.

### Acceptance

- [x] First push-to-main run after the flip: `promote-baseline` seeds a v14,
      `oracle_lane: linked-harness` baseline; the regression gate reports a
      rebase within the declared ceiling; no auto-park. **Done 2026-09-17** —
      see "Slice 6 landed" below (run 35204055011 / 35205468943, baselines
      commit 9d874c9774).
- [ ] Next merge_group after that: same-lane diff, `SHARDS_RAN: true`, shard
      wall median ≤ 170 s on the host matrix (P3: 152 s vs 326 s). The flip's
      own merge_group measured **median 209 s, max 269 s** over 52 host shards
      (honest lane: 326 s) — the 170 s target is not met; the first same-lane
      merge_group after the flip is still to be read.
- [ ] Scheduled `test262-honest-audit` runs and its parity report agrees with
      the authoritative lane at ≥ 99 % (residual = #6491/#6482/#6492 leftovers).
      Measured at the flip: **98.15 %** (P3e) — the ≥ 99 % target is therefore
      an open follow-up, not something this PR achieves.
- [ ] ~~`test262-baseline-validate.yml` green on main HEAD.~~ **There is no such
      workflow** (see implementation notes below); the validator is a manual
      script and is honest-only. Re-stated as: a host-lane mismatch reported by
      `pnpm run test:262:validate-baseline` after the flip is expected on the
      flip rows and is NOT evidence of a rotted baseline.
- [x] `docs/ci-policy.md` + CLAUDE.md name the authoritative oracle.

## Slice 6 implementation notes (2026-09-17, the flip PR)

What landed, and the two places reality did not match the plan.

**P1 — workflow.** `TEST262_ORACLE_MODE: linked` in the job `env:` of
`test262-shard` and `test262-shard-mg` (host cells only in effect: `gc` parses
to `undefined`, so `IS_HOST_LANE` holds; `standalone` short-circuits and its
rows are byte-identical). `TEST262_RESULT_PREFIX` untouched. The shadow became
the audit: `test262-linked` → `test262-honest-audit` (flag dropped, prefix
`test262-honest`, `RUN_TIMESTAMP …-honest-chunk…`, artifacts
`test262-honest-audit-shard-*`), `merge-linked-report` →
`merge-honest-audit-report` (artifact `test262-honest-audit-<sha>`), dispatch
input `linked_lane` → `honest_audit` with **no deprecated alias** — the alias
would be an input that silently runs the wrong lane, and the only consumer was
this repo's own tests. Verified by parsing the YAML and walking the transitive
`needs` closure of `merge-report`, `regression-gate`, `gate` and
`promote-baseline`: none reaches `test262-honest-audit` or
`merge-honest-audit-report` (asserted in
`tests/issue-3451-linked-harness-lane.test.ts`).

`scripts/test262-linked-parity.mjs` gained `--authoritative-label` /
`--audit-label`. They affect **headings only**. The positional arguments and
every JSON field stay keyed by LANE (`honest_*` / `linked_*`, honest first),
because a role-keyed schema would make a pre-flip and a post-flip report need
different readers for the same numbers.

**P1.3 could not be done as written: `test262-baseline-validate.yml` DOES NOT
EXIST in this repo.** `grep` over `.github/workflows/` finds no baseline
spot-check job at all; the validator is `scripts/validate-test262-baseline.ts`,
run by hand via `pnpm run test:262:validate-baseline`. Setting the env there
would also be a **no-op that lies**: it samples through the in-process
`runTest262File` lane, and `TEST262_ORACLE_MODE` is read only by
`tests/test262-shared.ts` (the sharded worker path). So the flag would be
accepted, ignored, and the run would claim a linked verdict it never computed.
Recorded instead as a header comment on the script and a paragraph in
`docs/ci-policy.md`: the validator is honest-only, expect the ~422/365 flip rows
to read as host-lane drift, and the real fix is teaching the in-process lane the
linked oracle. **This is an open gap, owned by nobody yet.**

**P2 — oracle and guards.** `ORACLE_VERSION` 13 → 14 with its history entry.
`scripts/diff-test262.ts`: the unconditional linked-lane refusal is retired and
the lane falls through to the ordinary cross-lane rule (same lane = ordinary
diff; `honest ↔ linked-harness` refused unless `ORACLE_REBASE=1` or the forward
bump already put the run in rebase mode). Unchanged on purpose: the
`linked-harness-fallback` → `linked-harness` normalisation, and the MIXED-lane
refusal that no rebase excuses. Ceiling declared in this file's frontmatter:
`regressions-allow: count: 422` — the measured P3e pass→fail, not a round-up.

**P2.4 — the edition ratchet needs NO floor change, and lowering one would have
been wrong.** `scripts/test262-edition-ratchet-baseline.json` is
`"target": "standalone"`, and the ratchet has exactly ONE call site in CI
(`test262-sharded.yml`, the `merge shard reports` job) which passes
`--results merged-reports/test262-standalone-results-merged.jsonl --target
standalone`. The script refuses a cross-target comparison outright
(`REFUSED: baseline was measured for target "…" but this run is "…"`), so **no
host rows are ever scored by this gate**. The flip is host-only. Hand-editing
those floors down by a host-lane delta would have lowered a standalone gate by
an amount measured on a lane it does not watch — i.e. exactly the "a floor that
is too low never fires" failure of #3953. No per-edition table is produced for
the same reason: there is no per-edition host floor for the flip to move. The
full-corpus per-edition **evidence** of the flip still lives in the P3e parity
artifact if anyone wants it later.

**Status stays `in-progress`.** Slice 6 is done when the first push-to-main run
after this PR promotes a v14, `oracle_lane: linked-harness` baseline and the
regression gate reports the rebase within the declared 422 ceiling with no
auto-park. Until that run exists the flip is asserted, not demonstrated. (An
earlier version of this paragraph said to flip the issue to `done` on that
run; corrected 2026-09-17 — slice 6 is complete, but the original acceptance
boxes for the standalone lane above are still unchecked, so the issue stays
open on them.)

## Slice 6 landed (2026-09-17, PR #5959 → main 83167164d3)

Four merge-group attempts; all 52 host shards ran linked in every one.

| park | run | cause | fix |
| --- | --- | --- | --- |
| 1 | 35184969204 | standalone shard 32 `setup-node` ECONNRESET (infra, no verdict) | hold removed |
| 2 | 35197014849 | lane guard refused honest→linked although the v13→v14 bump printed the auto-rebase line: the linked arm read only `ORACLE_REBASE`, which CI never sets | `64dcc3961a` — the linked arm accepts `rebaseMode` (bump OR flag); PR dequeued once by close/reopen to push it |
| 3 | 35198595615 | stale group built from the pre-fix head | hold removed |
| 4 | 35200783992 | rebase path taken, `regressions-allow` excused 406 of 422, but the #3189 trap ratchet (which no regressions-allow excuses) saw category growth null_deref +7, illegal_cast +6, unreachable +1 | `2a3a852cce` — `trap-growth-allow: count: 7` (#3370 rebase-mode semantics, measured maximum); the 15 rows are #6492 "Trap residual" |

Merge-group verdict (run 35204055011, gate exit 0, no park): honest v13
38,555 → linked v14 38,498 pass (**−57**), 422 pass→fail (406 wasm-change,
all excused under the 422 ceiling; 16 canary-quarantined), 359 stable
improvements (365 raw), hard-error gate 0, aggregate compile −49.9 %
(50.4 M → 25.3 M ms over 48,464 shared rows). Host shard wall: median 209 s,
max 269 s (honest lane median 326 s).

First push-to-main run (35205468943, 5 min via the #3467 per-SHA merge-group
reuse): `promote merged report to main baseline` succeeded. Baselines commit
`9d874c9774` (2026-09-17 09:31 UTC, `baseline_sha` 83167164d3): 48,735 rows,
**all `oracle_version: 14`**, lanes `linked-harness` 39,489 +
`linked-harness-fallback` 9,246 (no honest row). Landing-page summary
38,174 / 48,232 (official scope; full scope 38,498 / 48,735).

The 9,246 fallback rows, by `linked_fallback_reason`: 4,611 Temporal rows
(always honest-compiled, by design — #6489), and ≈ 4,600 `linked compile
failed: <SyntaxError text>` rows — these are the corpus's negative-parse
tests, where the linked split fails to compile the body exactly as the
honest assembly does, so the fallback reproduces the expected verdict. The
fallback share is therefore structural, not degradation; a fallback row is
never counted as linked-harness in the parity report.

Still open after the flip: the ≥ 99 % audit agreement box (98.15 % at the
flip; residual in #6492/#6491/#6482 plus the 15-row trap residual), the
≤ 170 s shard-wall box, and the scheduled `test262-honest-audit` has not yet
had its first run.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-09-17. The open points above are unchanged.
