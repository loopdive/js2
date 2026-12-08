---
id: 7704
title: "Prepared path: remove the deeplyFrozen WeakSet cliff (one entry per frozen prepared object)"
status: done
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: hard
reasoning_effort: max
horizon: s
sprint: current
task_type: performance
area: ir
goal: ir-full-coverage
related: [7695, 7380, 7684]
---

# Prepared path: remove the `deeplyFrozen` WeakSet cliff

## Problem (measured)

Measured by the #7695 lane on 2026-12-02, `origin/main` `d93a7ae7`, Node 22.23.5, 4 cores; probe `.tmp/acorn-ir.mts`
(acorn 8.16.0 as a script, cut after N top-level statements, `compile()` of `src/test262/test262-prepared-entry.ts`,
`target: "standalone"`, `JS2WASM_VALIDATE_PREPARED` unset). Write-up: issue #7695 (on branch
`claude/inspiring-gates-0vbz2g-7695`), term 4.

- `src/ir/program/data.ts` kept `const deeplyFrozen = new WeakSet<object>()` holding every object `immutableCopy`
  returned and every object `freezePreparedIrRuntimeValue` froze. At N=300: 3.8 M adds, 25 M `has`, at least 1.9 M
  entries alive at the end.
- V8 object identity hashes are 21 bits, so a weak table past about 2 M keys collides: `has`+`add` of a fresh object
  costs 0.9 µs at 1 M entries, 5.1 µs at 2 M, 28 µs at 4 M (micro-benchmark). `immutableCopy` self time is 2.8 s at
  N=200 and 66.7 s at N=300; this cliff is why the full 421-statement script does not finish in 20 minutes.
- `copyChildren` also wrote every copy into `nativeCollectionBrand.cache`, a second WeakMap of the same population,
  read only when `preparedValidationEnabled()`.
- Cumulative adds by kind at N=200 (2.6 M): arrays 553k; Wasm value-type leaf records ≈470k; `{name,type,mutable}`
  161k; recipe rows and `reserve` steps 73k each; `{declarations,reservationSteps}` 32k (backend resource recipes are
  re-declared and re-frozen on every check).

Measured in this lane (2026-12-02, base `4a72c98d`, N=60, call sites counted by instrumentation, not committed): the
table answered 1.38 M `has` in `immutableCopy`, 1.58 M in the identity shortcut of `preparedIrDataMismatch`, 2.0 M
through `isDeeplyFrozenPreparedIrValue` (the settled verdicts' `isImmutable` walk and the provider census' role index)
and 0.13 M in `freezePreparedIrRuntimeValue`. The copies come almost all from `freezeNativeResourceRecipe` (12,334
calls), `declareNativeStringOutputResources` (10,739) and `numberFormatRadixSupportDeclarations` (1,227).

## Implementation Plan

Direction (lead, binding): not a memo or a cleverer cache, but the #7380 step 5d removal: data hygiene is category b,
"freezing stays once, where the program is produced", prepared data is passed on by reference.

**Target module**: `src/ir/program/data.ts`; the data-node prototype rule lives in the shared leaf
`src/shared/contracts/settled-verdict.ts` (`hasDataPrototype`, `isFrozenDataNode`), which both sides already use.

**What replaces the table**: the fact the table recorded becomes a property of the data.

- A frozen array or plain record (`isFrozenDataNode`: frozen, prototype `Array.prototype` / `Object.prototype` / null)
  is the root of deeply frozen data. Every producer of prepared data must freeze bottom-up, children before their
  parent: `copyChildren` does, `freezePreparedIrRuntimeValue` does.
- A genuine `FrozenMap` / `FrozenSet` (private brand and exact prototype) carries one private bit, `#membersFrozen`
  on their shared base `FrozenCollection`. It is set through a module-local function bound in the class's static
  block (not a class property, so not reachable through `.constructor`), only by the two producers that establish it:
  `copyChildren`, whose members are copies or roots already deeply frozen, and `freezePreparedIrRuntimeValue` after
  its whole walk froze the members and found only data nodes. A `preparedIrReadonlyMap` of live members keeps the bit
  false, is not trusted, and is copied, as on base. One bit on each collection, not a table: an O(1) read, where
  reading the members (`[...map].flat()`) was O(size).
- `isDeeplyFrozenPreparedIrValue(value)` keeps its name and its readers (`immutableCopy`, the identity shortcut of
  `preparedIrDataMismatch`, the settled verdicts in `src/ir/program/settled-verdict.ts`, the census role index).

**What it removes**:

- `const deeplyFrozen = new WeakSet<object>()` and its two `add` sites;
- the per-object part of `freezePreparedIrRuntimeValue`'s `settledShapes` bookkeeping; what remains is one flag per
  call (`dataNodesOnly`): an array with a foreign prototype is frozen as data but keeps every collection of that walk
  unsettled, as the old flag kept it out of the table;
- the `nativeCollectionBrand.cache` write in `copyChildren` (the cache stays, filled only by the validation-only probe
  in `hasNativeCollectionState`);
- duplicate shape tests: the record/array prototype rule is written once (`hasDataPrototype`), used by
  `isFrozenDataNode`, by the settled verdicts' `isImmutable`, by `copyChildren`, and by `isNonDataObject` (the one
  refusal test of the comparison and the in-place freezer, which accept an array whatever its prototype). The
  collection brand + exact prototype test is written once (`genuineFrozenCollection`), used by
  `preparedIrFrozenCollectionMembers` and the predicate. The `FrozenMap.branded(x) || x instanceof Map` tests in the
  copy and the comparison stay: they accept a native `Map`/`Set` as input, a different question.

`freezePreparedIrRuntimeValue` is the in-place freezer: it stops at objects visited in the same call and at settled
collections, but not at frozen records or arrays, because some producers (e.g. `prepareWholeProgramRuntimeManifest`)
freeze a root shallowly and rely on this walk to freeze the children (the N=60 probe saw two such roots). Known cost:
each call walks every record and array it reaches (155k nodes at N=60 in total; 20 calls over one frozen root of 200k
records take 3.4 s). Its callers today walk small values (source sites, source maps, one formatter body) or run once
per runtime policy (`projection.runtime`, the codec's regenerated runtime), so this is linear in the program.

**Producers fixed to freeze bottom-up** (F3 of review round 1): `freezePlan` in `src/ir/program/abi.ts` left the
callable `signature` record unfrozen inside a frozen intent; the three `borrowing` records in
`src/ir/prepared-component-dependencies.ts` were unfrozen inside a frozen ABI dependency that reaches the component
candidate (`prepare.ts` `freezePreparedIrValue(input)`). A syntactic scan (`Object.freeze` of an object literal, or of
a local initialised with one, holding an unfrozen object or array literal; `src/ir/**`, `src/backend/wasmgc/{program,
resources}`, `src/compiler`, `src/test262`, 502 files) found 29 sites; the rest do not reach `freezePreparedIrValue`
or a settled verdict:

- `src/ir/string-method-surface.ts` (method rows) and `src/ir/program/builtin-prototype-keys.ts` (`conversions`):
  module constant tables, read for lookups only.
- `src/backend/wasmgc/program/native-string-values.ts:553` (`strings`): a dependency record holding live reservation
  objects, compared by identity in `native-values.ts`, never frozen as data.
- `src/backend/wasmgc/resources/native-invocation.ts:197` (`types: []`) and its non-empty sibling (frozen `types` of
  unfrozen rows): the file imports only `preparedIrDataMismatch`, and the layout is compared against a fresh one, so
  no identity shortcut applies.

The scan sees literals only; a producer that freezes a parent over a child it got from elsewhere is not found by it.
The instrumented N=60 run (below) is the evidence for that class on the measured path.

**Trusted, stated** (validation off): a frozen record or array with a data prototype is taken as the root of a deeply
frozen tree on its shape alone; its members are not looked at. The risk: a producer that freezes only the top of what
it hands over (a frozen record holding an unfrozen array) breaks that promise unseen. `freezePreparedIrValue` then
shares the record by reference instead of copying it, a settled verdict over it is kept, and a later write to the
unfrozen member is not seen by any check: the compiler acts on a stale verdict and miscompiles silently, without an
error. Nothing at run time guards against it; the evidence that no producer on the measured path does this is the
instrumented run below; with validation on (tests, CI) every trusted root is walked and a part under it that can
still change throws (see below). Likewise, with validation off, for a frozen data-shaped root, a nested function,
accessor or cycle is no longer refused and `preparedIrDataMismatch(x, x)` no longer walks; with validation on the walk
refuses a function or accessor, while a cycle stays accepted. A Proxy over a frozen record, and a frozen array with holes
or extra named properties, also pass by reference; no in-tree producer makes either. A collection forged with
`Reflect.construct(m.constructor, [entries], Object)` is out of scope (#7380: no blocking on forged in-memory
objects). That is the trust #7380 grants the compiler's own data; validation on enforces it. Evidence that no
producer on the measured path breaks the bottom-up rule: an instrumented N=60 run compared the table's answer with the
shape answer at every query; every query where only the shape said "deeply frozen" was confirmed deep by a full walk
at the copy, compare and settled-verdict sites (1.2 M + 0.17 M + 1.0 M queries, 0 shallow); the only shallow roots
were the two inside `freezePreparedIrRuntimeValue`'s own walk, which it still descends into.

**With the self-checks on** (`JS2WASM_VALIDATE_PREPARED=1`, tests and CI; round 4) the shape answer is checked, not
bypassed: when it is true, `checkFrozenBottomUp` walks the tree (a genuine frozen collection through its members,
anything else through `isFrozenDataNode` over data properties only) and throws `PreparedIrProgramInvariantError`
(`invalid-prepared-data`) naming the path to the first part that can still change, e.g.
`a root frozen as prepared data holds a part that can still change at (root).rows.0.cells`. After the walk passes,
the checked answer (true) is returned, so the self-checks take the same copy, compare and census paths as production:
`check:prepared-bytes` is identical with the switch on and off. The walk is `firstMutablePart` in
`settled-verdict.ts`, the one walk the settled verdicts' `isImmutable` also runs (it stops at known roots; the check
stops at none). Each tree is walked once per question; the validated `check:prepared-bytes` took 116 s against 127 s
for round 3's re-copy (one run each, idle 4-core box).

The 14 test cases that built a frozen record over data that can still change and expected a currentness re-check at
every later use (`isImmutablePreparedIrValue` exactness and the currentness rechecks in
`issue-7354-perf-string-authentication`, `issue-7354-perf2-settled-checks`, `issue-3518-native-object-get-owner`, and
the forged `units` map) now expect that throw at the named path. Their producers (`deriveNativeObjectAccessRequirements`,
`deriveNativeStringOutputRequirements`, `deriveNativeValueResourcePlan`, the formatter requirements record) freeze a
record over a borrowed program or options object: with validation off such a record is still settled on trust, so the
production compiler relies on its own program and options being frozen bottom-up, which `check:prepared-bytes` with
the switch on confirms for its 804 programs (no throw).

**Removed with #7380 5b** (lead decision, review round 1): the forged-data test cases above leave together with the
settled verdicts. Until then, in production the settle decisions at `native-string-output-requirements.ts` (`settledAtIssue` at issue,
`checkUnlessSettled` at use) and `native-value-resources.ts` (same pair) are unconditional: their inputs are frozen
roots (`Object.freeze([...])` of prepared data), so they settle at issue.

**Tests**: none leave. New: `tests/issue-7704-deeply-frozen-prepared-data.test.ts` (the switch set inside each test,
restored in `afterEach`): a produced copy is returned by identity; a `preparedIrReadonlyMap` of a live member is not
trusted and is copied; a frozen array under an unfrozen root is shared while an unfrozen one is copied deeply;
`freezePreparedIrRuntimeValue` freezes the children of a frozen top object and settles its map; a refusal part-way
(a `Date` deep inside) leaves every collection on the path unsettled; an array-subclass member keeps its map
unsettled and not immutable, with the switch off and on; the copy path refuses an array subclass, and copies an array
whose own `constructor` would redirect `map`'s species into a plain array with its holes kept; a `FrozenMap` subclass
member (plain, and one whose iterator hides a mutable member) is refused by `freezePreparedIrRuntimeValue`, which
neither walks nor settles it, and the map above it stays unsettled and not immutable with the switch off and on; with
validation on a checked root is returned by identity, and a frozen record over a mutable array, a frozen array over a
mutable record, an accessor and a function each throw the invariant error naming the path.

**Code-quality acceptance**: no new module, no new collection, no per-object state beyond one bit per frozen
collection; one record/array prototype rule and one collection brand rule (the native `Map`/`Set` input tests are a
different question and stay).

## Result (2026-12-03, final head)

Changed (against `origin/main`): `src/ir/program/data.ts` +105/−57, `src/shared/contracts/settled-verdict.ts` +24/−11,
`src/ir/prepared-component-dependencies.ts` +5/−5, `src/ir/program/abi.ts` +2/−2, `src/compiler/prepared-provider-census.ts`
+2/−1, `src/shared/contracts/prepared-validation.ts` +2/−0, new test +144 (round 3).

Base = this branch's changed `src/` files replaced by `origin/main`'s, everything else equal (file-copy A/B). Acorn
probe `.tmp/acorn-ir.mts`, validation off, shared box:

| run | N | base | head | sha1 (both) |
| --- | ---: | ---: | ---: | --- |
| first commit, base `4a72c98d` | 200 | 139.7 s, peak 2.39 GB | 174.3 s (load 13), peak 2.38 GB | `5f63db74cb0f` |
| first commit, base `4a72c98d` | 300 | 371–428 s (#7695 lane, 2026-12-02); own base run OOM-killed | 251.7 s, peak 4.33 GB | `247196953771` |
| round 2, final | 200 | 107.8 s, peak 2.48 GB | 89.3 s, peak 2.08 GB (load 5) | `5f63db74cb0f` |

- `check:prepared-bytes` (804 rows): identical to base with validation off and with it on (every round).
- `isDeeplyFrozenPreparedIrValue` on a 200k-entry settled `FrozenMap`, 200 queries: 0.09 ms; 20
  `freezePreparedIrRuntimeValue` calls over it: 0.2 ms.
- Tests (validation on, batches of ≤4 files): the 21 files that import `data.ts`, the settled verdicts or the census,
  plus the new one, pass except failures identical on base (`issue-3518-native-number-format-resources` 3,
  `issue-3518-program-codec-replay` 5, `issue-3518-checked-delay-combinator-reservations` 4,
  `issue-3518-typed-program-source-free` 4). `issue-6915-linear-owned-ascii-append-copy-kernel` stops at a missing
  evidence environment variable (`JS2WASM_APPEND_EXPECTED_PROVENANCE`); not run on base.
- No table remains: `deeplyFrozen` is gone, and `nativeCollectionBrand.cache` is written only by the validation-only
  probe. N=300 was not re-measured after the review rounds.

### Re-measured on current main (2026-12-03, release review, after round 3)

Acorn N=200, RegExp peeled, validation off, base = merge-base `af945049`, runs in the order base/head/head/base on a
4-core 16 GB box (reviewer's runs, PR #7777 release review):

| run | time | peak RSS (`maxRSS`) | binary |
| --- | ---: | ---: | ---: |
| base 1 | 137.5 s | 3,074 MB | 1,358,877 B |
| head 1 | 97.2 s | 2,699 MB | 1,358,877 B |
| head 2 | 92.4 s | 2,637 MB | 1,358,877 B |
| base 2 | 123.0 s | 3,607 MB | 1,358,877 B |

- **Live heap:** the largest heap after a mark-compact (`--trace-gc`) is base 813 MB, head 695 MB (−15%).
- `maxRSS` is GC-timing noise at this size: base's own two runs differ by 0.5 GB. The +9–17% peak RSS of an earlier
  re-measurement (lane L7716: time 189/179 s → 144/141 s) is within that noise; head retains less memory.
- **Shape trust, instrumented** over `check:prepared-bytes` (804 programs, validation off): 247,567 answers of
  `isDeeplyFrozenPreparedIrValue` were true, each re-checked by a full walk: 0 shallow.

## Review

- **Round 1 (2026-12-03)**: correctness MET on the production path as sampled, quality NOT MET. F1 (O(size) collection
  test), F2 (unsettled collections trusted), F3 (producers freezing only the top), F5 (tests, switch header, census),
  F6 (stale comments), F7 (shape rule twice) fixed; F4 and F8 documented under "Trusted, stated" and "Removed with
  #7380 5b".
- **Round 2 (2026-12-03)**: NOT MET for R2-2 (a collection settled over an array with a foreign prototype), R2-1 (the
  setter reachable via `.constructor`), R2-3 (the prototype rule still inline three times; acceptance overstated) and
  R2-4 (tests); all fixed, with R2-5 (stop at settled collections; remaining walk cost stated) and the R2-6 nits.
- **Round 3 (2026-12-03)**: F1 (bug: `freezePreparedIrRuntimeValue` tested the brand two ways, so a `FrozenMap`
  subclass reached via `.constructor` was walked through its own iterator and the map above it settled) fixed: the
  walk computes `genuineFrozenCollection` once per item, a branded non-genuine collection takes the record path and is
  refused, and only the genuine collections walked are settled (stricter than base, which walked it but settled
  nothing). F2 (bug: `copyChildren` copied an array subclass through `map`'s species, then settled the map above it)
  fixed: an array with a foreign prototype is refused by the same `hasDataPrototype` rule as a record, and the copy is
  built with `forEach` into a plain array, so neither a subclass nor an own `constructor` reaches it (holes are kept as
  `map` kept them). F3 (a shallowly frozen record is trusted) accepted: the trust model is unchanged and the risk is
  stated under "Trusted, stated". F4 (comment wrap) and F5 (the brand test evaluated twice on the stop test) fixed.
- **Round 4 (2026-12-03, release review)**: REQUEST_CHANGES on F3 (the bottom-up rule was never checked; validation on
  bypassed the trust and hid a violation). Fixed: with validation on, a true shape answer is checked by a full walk
  (`firstMutablePart`, shared with the settled verdicts' `isImmutable`) that throws `PreparedIrProgramInvariantError`
  naming the first part that can still change, and the checked answer is returned; the 14 forged-data test cases now
  expect that throw; the "validation re-proves every root" claim corrected here and in `prepared-validation.ts`. Nit:
  `copyChildren` copies an array with an index loop that keeps holes (an own `forEach` can no longer redirect it).
  The re-measurement above replaced with the reviewer's numbers.
- **Round 5 (2026-12-03, delta review)**: REQUEST_CHANGES on 235 test failures new against main: fixtures spread a
  prepared program (or passed a literal options record) and a requirement record was then frozen over it. Fixed in the
  tests only, through one helper, `frozenFixture` (`tests/helpers/rebuilt-prepared-data.ts`, in-place bottom-up
  freeze via `freezePreparedIrRuntimeValue`, identities kept), used by the 11 fixture builders. Positive-first
  corruption probes now take the positive over a frozen twin and edit a separate copy, frozen before the derivation;
  the five cases that changed data after issue (string-output options, metadata payload and allocation snapshot;
  prototype borrowed instructions; number-primitive value plan) now expect the refusal at issue, as in round 4, and
  the getter-result forgery keeps only the fresh-issuer check. Comparison over the 164 test files that import prepared
  data, settled verdicts, native requirements or wasmgc program/resources (head merged with main `84e82a73` vs that
  main): 225 vs 225 failing tests; 1 fixed (`issue-3518-native-authentication-performance`, the captured-probes
  case); 1 new, a producer violation in src, not a fixture: `projectFrozenIrBodyOwnerCensus`
  (`src/ir/frozen-body-batch.ts`) freezes only the owner array, so `--target linear` compiles fail with validation on
  (`issue-3526-string-boundary-charcodeat`, "still lowers charCodeAt on the linear backend"). Open.

## Acceptance

- No weak or strong collection holds one entry per frozen prepared object on the production path (validation off).
- `npm run -s check:prepared-bytes` output identical to base (file-copy A/B in this worktree).
- Acorn prefix binary sha1 identical: N=200 `5f63db74cb0f`, N=300 `247196953771`.
- Typecheck, the ratchet gates, and the tests that import `data.ts`' freezers, run with validation on.
