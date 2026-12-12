---
id: 7915
title: "Native realm: complete intrinsic rows, so a member query on Date.prototype, RegExp.prototype, Math, Object or the global object stops trapping"
status: in-progress
sprint: Backlog
created: 2026-12-07
updated: 2026-12-12
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, runtime
goal: ir-full-coverage
horizon: m
assignee: "ttraenkler/L7704"
parent: 7350
related: [7350, 7739, 7897, 7609, 7561, 7816, 7566]
# 2026-12-07: id reserved for ttraenkler/L7704 by the lead (plan-only first; code after the lead accepts the plan).
---

# #7915: complete intrinsic rows in the native realm

S1 landed in #8008. The immutable global values from S4 landed in #8010. The lead approved S2 on 2026-12-12.

### S1 implementation on `838d7d6b`

The Prepared realm now pins the catalogued Date.prototype and RegExp.prototype string methods through the family
pinning table. The Annex B property `toGMTString` refers to the same function as `toUTCString`. Replacing either
property preserves the other's value. A method whose algorithm is unavailable still aborts when called.

Both prototype objects retain their partial-row guards. RegExp still lacks `compile` and symbol methods, and Date
still lacks its symbol method. The existing RegExp fixed-property rules remain in force. New function selectors follow
the existing Math own-properties selector, so previously compiled Math selections keep their meaning.

The original ES5 descriptor test `15.2.3.3-4-167` reads the RegExp constructor's prototype without a RegExp
allocation. Its IR contains a read of `prototype` and a descriptor query for `toString`. Pinning now accounts for a
prototype read through a constructor alias, and for a computed key on an identified constructor. An unrelated
computed property read does not by itself pin that constructor's methods. An opaque Script-binding read combined
with an unknown key can still reach the row's named abort.

The 805 Prepared proving programs produced the same outcomes as the base, including 753 byte-identical binaries,
51 matching refusals and one matching compiler exception. The descriptor, alias, mutation and call witnesses are
in `tests/issue-7915-intrinsic-method-descriptors.test.ts`. A separate Node 25.9.0 reference run verified all 47
string-named Date.prototype descriptors available in that engine and 14 RegExp.prototype descriptors (all except
`compile`) against compiler bundle `3fb3c993`.

The official December 12 ES5 failure ledger identified 92 Date.prototype or RegExp.prototype cases. All 92 failed on
`838d7d6b` with the original harness. S1 passes 57 of the same files. The remaining 35 produce run-time failures,
including four that were rerun individually after reaching the parallel compilation time limit.

Across those 92 original-harness binaries, the paired median size increase was 1,374 bytes (median relative
increase 1.24%). Seven grew by more than 10,000 bytes. The largest absolute increase was 30,136 bytes, from
306,735 to 336,871 for Annex B `Date/prototype/getYear/B.2.4.js`. The largest percentage increase was 14.87%.

### S2 implementation and measurements against `b2c11020`

Math and Object static methods use their realm function identities in reads and property descriptors. Math’s numeric
call plans and its function lengths now share the same data. The four Math functions without a numeric intrinsic
also have descriptor rows. Calls through a saved function value still require an implemented algorithm.

An escaped Object constructor can be mutated when the program contains no folded Object static call. Programs with
a folded static, or with only an indirect route to the constructor through an unrecognized receiver, retain the fixed
row. A partially materialized row continues to guard omitted keys. Math holds its constants, symbol tag and method
identities where the corresponding operations need them.

The real Test262 harness reproduced all 40 Math or Object runtime failures selected from the ES5 ledger. The
integrated S2 compiler passes 39 of them (24/25 Math and 15/15 Object). The remaining file,
`language/statements/function/S13.2.1_A5_T2.js`, calls a saved Math.sin function. A separate set of 56 previously
green IR controls from the landed ledger still passes. The controls cover seven groups of eight distinct files, from
Math calls to Date/RegExp prototypes and the global value properties. An additional 26 post-ES5 name, length and
descriptor cases pass. On the baseline, 15 failed at runtime and 11 failed compilation. These three measurements
cover distinct original files. The historical 322-file list could not be reconstructed.

The 40 paired standalone binaries total 7,427,407 bytes on the baseline and 7,814,429 after S2. All grew. The
median increase is 12,920 bytes (median relative change 4.27%). In the Math subset the median is 716 bytes, and in
the Object subset it is 12,929. The largest increase is 21,953 bytes in `15.2.3.5-4-10.js`. The largest percentage
increase is 20.09% in `15.2.3.5-4-33.js`.

A generic descriptor helper can observe many distinct function objects. Their names, initialization and callable
identity checks account for much of the growth. The constructor dispatcher had the same size in three inspected
binaries. Restricting Object's selector to a direct use of its pristine binding removed 13,421 unnecessary bytes
from the Math descriptor case `15.2.3.6-4-38.js` in the paired pilot. The integrated binary for that case is
323,209 bytes, up from 301,402 on the baseline.

Across 805 Prepared proving programs, 752 binaries were byte-identical and all 52 refusal/exception outcomes matched.
The single changed binary holds the Math object for `var g = Math.max;`.

**Line references** are against main `2958a098` (2026-12-07). Measurements name their own base.

## Problem (measured)

The census bucket is `native-realm builtins:unmodelled:%X%`, the second-largest trap on the Prepared path. T-main-red
measured it on main `2f3b1b62` on 2026-12-07 with `scripts/ir-census/prepared-census.mts --harness real`, over the ES5
list plus a 2,000-file sample of the rest:

- **322 files**, 282 of them ES5.
- In **305**, this trap is the only compiled abort.

I re-ran the 322 files on main `83fcea00` (2026-12-07): **314 still trap on the same row**, and 8 now pass.

| Row | Files | ES5 | Only blocker | Still trapping on `83fcea00` |
|---|---|---|---|---|
| `%Date.prototype%` | 112 | 93 | 111 | 112 |
| `%GlobalObject%` | 77 | 71 | 64 | 71 |
| `%RegExp.prototype%` | 68 | 66 | 66 | 68 |
| `%Math%` | 36 | 27 | 36 | 34 |
| `%Object%` | 16 | 15 | 16 | 16 |
| `%Array%`, `%Number%`, `%String%`, `%RegExp%`, `%Date%`, `%Boolean%`, `%Function%` | 13 | 10 | 12 | 13 |

## What "unmodelled" means

A catalog row in `src/runtime/contracts/native-realm-catalog.ts` with `identityOnly` (or `fixed`) is held by its
identity plus a named few own properties. `modelledRow` drops the rest of the row's `properties`, even though the
catalog lists them completely.

When a kernel operation reaches such a row for any other key, the outcome cannot be proven, so it calls the row's
named abort, `<realm>:builtins:unmodelled:<id>` (`buildUnmodelledDispatch`,
`builtin-function-property-bodies.ts:137`). The operations that reach it are:

- [[Get]] and [[GetOwnProperty]];
- `hasOwnProperty` and `propertyIsEnumerable`;
- a [[Set]] or [[Get]] that walks *through* the row as a prototype. For example, `d.myX = 1` on a Date instance has
  to prove that `Date.prototype` has no setter called `myX`.

The catalog lists the remaining gap itself: `NATIVE_REALM_CATALOG.remaining` contains "complete intrinsic descriptor
population".

Probes on main `83fcea00`. Each is a script run through the census tool; the files are in `.tmp/c7915/probe/`.

| Probe | Result |
|---|---|
| Shape queries on an unimplemented `String.prototype` member (wrapper family) | pass |
| A call of that member | trap `__js_value_unsupported_at` (unnamed) |
| `Date.prototype.getDay`; `Date.prototype.hasOwnProperty("nope")`; `d.myX = 1` on a Date | trap `%Date.prototype%` |
| `Object.getOwnPropertyDescriptor(Math, "sin")` | trap `%Math%` |
| `getOwnPropertyDescriptor(Object, "getPrototypeOf")` | trap `%Object%` |
| `this.NaN`; `getOwnPropertyDescriptor(this, "NaN")`; `this.p = 1` | trap `%GlobalObject%` |
| Script `var v` read as `this.v`; `Object.create(this)` | pass |

What the files do, from a source scan:
- Most are **shape tests**: `getOwnPropertyDescriptor`, `verifyProperty`, `length`, `name` and `prop-desc` on a
  member.
- Many others use **an instance or the row as a descriptor or prototype object**: `Object.create({}, {p: new
  Date()})` and `defineProperties`. These read `value`, `get`, `configurable` and so on through the partial
  prototype.
- A minority **call** a member that has no algorithm, such as Annex B `getYear` and `setYear`.

## Shared representation: the wrapper families' complete-row mechanism, extended

The realm already has the mechanism; it is not used for these rows. The wrapper families (String, Number, Boolean)
hold their prototype rows whole, with no `identityOnly`. Every member is a catalog row and a
`NATIVE_VALUE_INTRINSICS` value. It is pinned by the family table `pinnedMembers`
(`src/ir/program/native-realm-requirements.ts:280`), which holds the members a constant key names, or all of them
where a key is computed. A call of a member without an algorithm is the dispatcher's run-time abort
(`src/backend/wasmgc/program/native-realm.ts:342`). So shape queries pass, and only a call traps.

#7915 extends that one mechanism instead of adding per-intrinsic code:

1. **Rows complete by default.**
   - Date.prototype, RegExp.prototype, Math, the Object statics and the small constructors drop `identityOnly`.
   - `fixed` stays where the IR answers a member without reading it (RegExp `exec` and the flag accessors, #7826).
   - Each member that has no algorithm keeps `implementation: "unavailable"`.
2. **One pinning table.**
   - Date, RegExp, Math and the Object statics join `pinnedMembers`' family table. Date's fixed `DATE_TIME_METHODS`
     list becomes a `pinnedMembers` entry in RegExp's shape (experiment 3).
   - That table is the one place that decides which members a realm holds, in the same row shape as the wrappers
     and with no new predicate.
   - The NATIVE_VALUE_INTRINSICS rows are appended, since the list is positional. `MATH_OWN_PROPERTIES_SELECTOR` is
     `length`, so it moves with them; the plan keeps it last.
3. **Math's members become catalog rows, from one source shared with #7566.**
   - Today Math has callable rows only for `pow` and the extrema. The other ES methods are a name list,
     `mathMethodKeys`, beside a separate registry: `MATH_METHODS` / `IR_MATH_METHOD_TABLE`
     (`src/ir/math-method-table.ts:34`). That registry is #7566's library surface; it holds each member's arity and
     intrinsic.
   - **One member table.** The names and arities move to `src/shared/contracts/` beside `math-extrema.ts`, below
     both the catalog and the IR. `MATH_METHODS` keys its plans by that table, and the catalog builds Math's rows from
     it: `length` is the arity.
     - **Boundaries:** the new module gets a `scripts/compiler-boundaries.json` row (`state: clean`,
       `layer: foundation`), like its sibling `src/shared/contracts/math-extrema.ts`.
     - **Scope:** the shared table replaces only the catalog's list (`mathMethodKeys`) and the IR's
       (`MATH_METHODS`). The legacy codegen keeps its two arity tables, `src/codegen/builtin-fn-meta.ts:~245` and
       `src/codegen/property-access-dispatch.ts:~2444`. They are known legacy duplicates that stay because of the
       direct-AST freeze: folding them in would touch gc output. A Math member's `length` then has one source on the
       Prepared side and a recorded duplicate on the legacy side, not an unnoticed third copy.
   - **No blanket "unavailable".** A row is `"native"` exactly when the realm holds a Prepared callable body for its
     intrinsic, and "unavailable" otherwise. Today that is `pow` and the extrema. #7566's Prepared callable resource
     (its slice 12) is the one predicate that turns more members on.
   - **Sequencing:** S2 follows #7566's Prepared-callable slice, or ships the shared table with that predicate
     returning today's answer, so the provider slice flips a row without editing it. Before S2's code I agree which
     of the two with #7566's lane on #7526. #7566's slice 10 ("Math as a value", `prop-desc`, `length`/`name`) is
     the same goal for Math, so S2 is that slice's realm half, not a second implementation.

   **Behaviour change S2 makes (review finding 1).** Two IR decisions read `unmodelledMathMethod`; with every member
   a row, both answer as for a modelled member:
   - `identifier-read.ts:94` refuses at build time a dynamic call of a Math member without a row ("Math.<m> has no
     materialized function for a dynamic call"). After S2 it no longer refuses: `var f = Math.sin; f(1)` compiles,
     and the call is the dispatcher's run-time abort (named by S5), or #7566's body where one exists. Today's refusal
     is a claim and then a withdrawal, which the IR rule forbids, so the run-time abort is the intended answer.
   - `source-plain-objects.ts:200` lets the plain-object model own a Math read unless the member is unmodelled. After
     S2 it owns every member read, so `mathOwnProperties` decides as for any modelled member.
   - **Lane:** both are reached only through `realmIntrinsicRead` (`identifier-read.ts:136`). That returns a row only
     where `resolver.createsFunctionObjects()` holds, which is `nativeDynamicLane(policy)` with native strings
     (`source-dynamic-contracts.ts:331`). The ordinary gc IR lane never reaches them, so gc output is unaffected.

   | Program (Prepared, standalone) | Before (measured, `83fcea00`) | After S2 (expected) |
   |---|---|---|
   | `var f = Math.sin; f(1)` | compile error: `identifier "Math" is not in scope` | compiles; the call is the named run-time abort `builtins:unavailable:%Math.sin%` |
   | `var f = Math.exp; f(0) === 1` | compile error, as above | the same, until #7566's provider makes `exp` `"native"`; then pass |
   | `var f = Math.max; f(1, 2) === 2` | pass | pass, unchanged |
   | `Object.getOwnPropertyDescriptor(Math, "sin")` | trap `builtins:unmodelled:%Math%` | pass |

   S2 adds these four rows as tests.
4. **The global object** is a different shape and is a separate slice (see below). Its own properties are:
   - the ES global value properties `NaN`, `Infinity` and `undefined` ({!w, !e, !c});
   - the global functions and constructors ({w, !e, c});
   - the script's `var` and function bindings, which are non-configurable;
   - keys added at run time (`this.p = 1`, `delete this.p`).

   Pieces 1 and 2 cover the first two items, the catalog data. The binding-backed and dynamic keys need #7609's
   global-object storage, which is not a catalog question.

One named abort for a call stays the follow-up. Today a call of an unavailable member traps as the unnamed
`__js_value_unsupported_at`. It should name its row (`builtins:unavailable:<id>`) through the same
`buildUnmodelledDispatch` pattern, so the next census can bucket calls by member. That is one generic arm, not one per
intrinsic.

## Yield, measured where possible

**Experiment 1 (measured, main `83fcea00`, local and not committed):**
- **Change:** drop `identityOnly` from `%Date.prototype%` and `%RegExp.prototype%`, and append their member ids to
  `NATIVE_VALUE_INTRINSICS`.
- **Run:** the 180 files of those two rows, with `prepared-census.mts --harness real`.
- **Result: 68 files pass, 66 of them ES5.**
  - `%RegExp.prototype%`: **41 of 66** ES5 files.
  - `%Date.prototype%`: **25 of 93** ES5 files.
- **Not yet passing:**
  - 40 `getOwnPropertyDescriptor(Date.prototype, "<m>")` files: the descriptor is `undefined`, because the member is
    not held.
  - 11 Annex B `getYear` and `setYear` files: calls without an algorithm.
  - 10 `defineProperty` files: `__js_value_unsupported_at`.
  - 5 RegExp files still trap on the row.
  - The rest throw assertions; not yet triaged.

**Experiment 2 (measured):** holding the Date members with their prototype instead of per member changes nothing on
those 40 descriptor probes. So `heldWith` is not the gap.

**Experiment 3 (measured, main `83fcea00`, 2026-12-07): the Date-pinning hypothesis is confirmed.**
- **Why Date lagged:** the Date family in `HELD_FAMILIES` pins a fixed list, `pinned: () => DATE_TIME_METHODS…`
  (`native-realm-requirements.ts:371`). RegExp uses `pinnedMembers`, which holds the members a constant key names.
- **Change:** experiment 1, plus the Date family's `pinned` replaced by
  `pinnedMembers([{ name: "Date", creates: create-date, always: DATE_TIME_METHODS }])`, in RegExp's shape.
- **Result:** `%Date.prototype%` rises from 25 to **69 of 93** ES5 files (79 of 112 files in all).
- **The 24 ES5 files left** are calls of members without an algorithm: the Annex B `getYear`/`setYear`/
  `toGMTString` values, `defineProperty` tests that call the member, and `assertRelativeDateMs`. All of them trap at
  the unnamed `__js_value_unsupported_at`, which is S5's target.

**Binary size, S1 (measured, `83fcea00`):**
- **Method:** experiments 1 and 3 on the 180 files of the two rows, with the census recording each Prepared binary's
  length. The census edit was local and not committed.
- **Result, against the same files on base:** median **+495 B (+0.42 %)** on a 96 KB median binary; minimum −292 B;
  maximum **+35,702 B (+20.6 %)**.
- **The cost is concentrated:** 18 of the 180 files grow by more than 10 KB. These are the computed-key programs,
  for example `defineProperty/15.2.3.6-3-171-1.js` (270 KB → 306 KB), which pin every Date.prototype member: about
  45 function objects with their descriptors and no bodies.
- **The other 162** grow by under 10 KB, a median of a few hundred bytes.
- **Accepted known cost (RV and lead, 2026-12-07):** the 18-file tail, max +35.7 KB, is accepted as is. A computed
  key gives the compiler no member set, so lazy pinning is not possible statically, and a run-time materializer would
  be a larger new mechanism. If it matters later, the lever is one shared descriptor and function-object shape per
  row (a backend change), not deferred pinning.

| Slice | Rows | Single-blocker files (ES5) | Yield | Size |
|---|---|---|---|---|
| S1: Date.prototype + RegExp.prototype complete and in the pinning table | 2 | 177 (156) | **110 ES5 measured** (Date.prototype 69, RegExp.prototype 41; experiments 1 and 3) | **measured:** median +495 B (+0.42 %), max +35.7 KB (+20.6 %) |
| S2: Math + Object statics complete (Math rows from the shared member table) | 2 | 52 (42) | estimate ~35 ES5: almost all are shape tests | to be measured; a computed key on Math pins about 40 members (estimate) |
| S3: the small rows (Array, Number, String, RegExp, Date, Boolean, Function) | 7 | 12 (9) | estimate ~8 ES5 | to be measured |
| S4: global object: catalog value properties and global functions, then #7609-backed dynamic keys | 1 | 64 (61) | estimate: ~15 from catalog data alone (`NaN`/`Infinity`/descriptor tests); the rest need dynamic global keys | to be measured |
| S5: named abort for calls of unavailable members | all | 0 directly | re-buckets the call failures by member | one abort function per realm that holds an unavailable member |

**Order, by yield per unit of new code:** S1, then S2, then S3, then S4. This differs from the guess of "GlobalObject
and Math first":

- S1 needs no new mechanism, only rows joining an existing table, and has the largest measured yield.
- The global object has the most single-blocker files, but most of them need a different mechanism: dynamic and
  binding-backed own keys. Only its catalog part is cheap.

## Overlap

- **#7350 (parent, built-in globals as values):** #7915 is its remaining item "complete intrinsic descriptor
  population", done in #7350's own pinning table (B3a, B3b-0, #7561). No second admission path.
- **#7739 (RegExp.prototype `source` and flags as accessors): landed** as PR #7791, merged 2026-12-05; its issue
  file still says `in-progress`. Its getters (`REGEXP_GETTER_IDS`), its `fixed` list (with #7826) and its named
  identity-only aborts are all on main `83fcea00`, and experiments 1 and 3 ran on top of them.

  **Sequencing:** S1 neither waits nor merges anything in. It branches from current main and keeps #7739's accessors
  and `fixed` list unchanged, dropping only `identityOnly` from the RegExp.prototype row.

  **Coordination:** before S1's code, I ask the #7739 lane (L7699o) on #7526 whether any #7739 follow-up is in flight
  on that row. If one is, S1 merges main after it lands; it never takes an unmerged branch.
- **#7897 (Math namespace embeds every library body):** that is the legacy codegen's global object
  (`standalone-global-object-carriers.ts`), not the Prepared realm. No shared code. S2's Math rows add no
  library body: a row is `"native"` only where its body already exists. The S2 acceptance criteria pin that.
- **#7609 (the global object as a realm identity, in progress):** S4 builds on its row. Open PR #7961 ("share one
  Script global object with verified eval", #7363/#7609, branch `codex/global-eval-annexb-main-dec05`) changes the
  same global object. S4 starts only after #7961 lands, or after its lane agrees on #7526. The dynamic-key part needs
  #7609's storage decision, so S4 asks the lead before going past the catalog data.
- **#7566 (correct Math library; #7895, #7896) and its slices 10 and 12:**
  - #7566 owns which Math members have a Prepared body. S2 reads that answer from the shared member table and never
    writes it, so there are no blanket "unavailable" rows for members #7566 implements.
  - #7566's slice 10 ("Math as a value", `prop-desc`, `length`/`name`) is S2's goal for Math; S2 is its realm half.
  - S2 starts only after agreeing with #7566's lane which lands first.
- **#7816 (the ordinary Math object):** on main; its issue file still says `in-review`. Its `initialStringKeys` miss
  proof for Math is the precedent S2 extends: a complete Math row makes that list derived rather than hand-kept.

## Implementation Plan

### Modules

All changes stay inside the existing layering:
- `runtime/contracts/native-realm-catalog.ts`: the rows, `identityOnly` and `NATIVE_VALUE_INTRINSICS`.
- `ir/program/native-realm-requirements.ts`: the family table in `pinnedMembers` and `HELD_FAMILIES`.
- `backend/wasmgc/program/native-realm*.ts`: no change expected. The dispatcher already aborts the call of a held
  member without an algorithm.

### Reuse and duplicates removed

- The wrapper families' complete-row path, reused as is.
- Math's `mathMethodKeys` name list and `unmodelledMathMethod` disappear once Math's members are catalog rows; the
  rows become the one source of Math's key set.
- `provesConstructorOwnMiss` is the one-off precursor of "a complete row proves a miss". It has two Prepared consumers:
  - `dynamic-member-access.ts:188`, a constructor's own miss on `dyn.member_get`;
  - `native-builtin-functions.ts:623`, the inherited Object.prototype method on a partial constructor.

  The PR that removes it shows that both sites give the same answer through the complete row, with a test for each
  of the three Object.prototype method names on each partial constructor. If either site differs, it stays.

### Acceptance criteria

**Correctness**
- Each slice's census figure is measured on the 322-file list with `prepared-census.mts --harness real` on the
  current main, and recorded in the PR with its base.
- No pass → not-pass in the ES5 edition gate.
- Standalone only. gc output byte-identical (`byte-diff-corpus --corpus sample`).
- `prepared-byte-identity` changes only where a program holds a newly complete row. Each change is explained in the
  PR.

**Code quality (IR rule)**
- The new rows join existing tables in the existing row shape: no per-intrinsic predicate and no second pinning path.
- Net code shrinks or stays flat outside the catalog data: `mathMethodKeys`, `unmodelledMathMethod` and, if
  redundant, `provesConstructorOwnMiss` go.
- **Binary size:**
  - No realm gains a member body. A row is `"native"` only where its body already exists, and `mathOwnProperties`
    still decides whether Math's keys are held.
  - Each slice reports the Prepared size change on its files (median and max, with the base), as S1's measurement
    does.

### Out of scope

- Algorithms for the unavailable members (Date arithmetic, Annex B `getYear`/`setYear`, Math transcendental
  functions). Each is its own slice once S5 names its call failures.
