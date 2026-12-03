---
id: 7702
title: "Prepared path: a string emit re-authenticates the whole native string pack (remove, per #7380 step 5b)"
status: done
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
task_type: performance
area: ir, backend
goal: ir-full-coverage
assignee: ttraenkler/L7695
related: [7695, 7380, 7684]
---

# A string emit re-authenticates the whole native string pack

## Problem (measured)

Measured by the #7695 lane on 2026-12-02, `origin/main` `d93a7ae7`, Node 22.23.5, 4 cores (write-up: the
#7695 issue file on branch `claude/inspiring-gates-0vbz2g-7695`, term 1). Input: the first N top-level statements of acorn
compiled through `src/test262/test262-prepared-entry.ts` (probe `.tmp/acorn-ir.mts`, scratch).

`emitPreparedNativeStringLiteral` → `completedOwner` (`src/backend/wasmgc/program/native-string-values.ts`) costs
4.7 / 8.9 / 21.8 / 84.6 s inclusive at N = 60 / 120 / 200 / 300 (22 % of 376 s CPU at N=300, growth exponent 1.8).

Every literal, concat, `string.eq` and `string.len` the bodies emit calls `completedOwner`, which calls `ownerFor`:

- re-asserts the reservation input (`assertNativeStringValueReservationInput`) and re-reads the realm literal input;
- re-walks the literal inventory, and through `nativeStringOutputReservationInventory` re-declares the string-output
  recipe, deep-freezes it and deep-compares it;
- checks the phase token of every reserved row;
- then every `requireCompleted*` of the sub-packs re-checks its own dependencies.

The cost of one emit grows with the pack, so the total is literals × pack. On top of that, `requireOwnerOccurrence`
(concat, eq, len) scans every occurrence of the census per emit, and `emitPreparedNativeStringLiteral` falls back to a
linear `plan.literalUses.findIndex` when the plan was issued for a non-canonical census.

An experiment that returned the filled owner at the top of `completedOwner` gave an identical binary (sha1
`247196953771` at N=300) and 283 s instead of 371–428 s.

## Decision

Not a memo or a settle-once flag. #7380 (Decision, inventory rows M3 and M4, step 5b) classes owner and completion
re-authentication as category b, "remove": `ownerFor` becomes a field read, forged-plan tests leave with the mechanism
they attack, behaviour tests stay, and the invariants live in the stage validators
(`src/ir/program/validate-physical-plan.ts`, `src/wasm/physical/validate-module.ts`, on under
`JS2WASM_VALIDATE_PREPARED=1`). This issue is the slice of 5b on the string-value emit path.

## Implementation Plan

Target module: `src/backend/wasmgc/program/native-string-values.ts` only, plus one line in
`src/backend/wasmgc/program/native-realm.ts` (its `current` called the string inventory only to re-authenticate it).

What is removed:

1. `ownerFor` becomes a field read: `owners.get(pack) ?? fail(...)`. Removed with it: the ledger identity check
   (`owner.tx !== tx`), the re-assertion of the reservation input, the realm literal re-read and the retained
   `sourceInput` it compared against, the literal / output / number inventory re-walks, the per-row token and type
   checks. All of these ran once at reservation already (`reserveNativeStringValueResources`), on the same frozen
   input. `Owner.tx` and `Owner.sourceInput` go. `nativeStringValueReservationInventory` keeps its now unused `tx`
   (as `_tx`): it shares the signature of the sibling `*ReservationInventory` accessors, which the rest of 5b turns
   into field reads together, and one of its test callers (`tests/issue-3518-native-getter-resource-join.test.ts`) is
   red on main (7 tests, an IR verifier error in the fixture program, identical on base), so the pre-commit and
   pre-push changed-test gates refuse any edit of it.
2. `completedOwner` leaves the emit path. Its body folds into `requireCompletedNativeStringValues`, its only other
   user, which the consumer and the realm call a fixed number of times per compile (after fill and after seal). That
   function and the sub-pack `requireCompleted*` it calls stay for the rest of 5b; this slice does not touch the 40
   `requireCompleted*` files.
3. `requireOwnerOccurrence` and `allOccurrences` are deleted. They re-proved that an emitted concat / eq / len is an
   occurrence of the census for that owner. The bodies the consumer lowers are the census's executable projection, so
   only a forged request reaches the check (the test file that pins it says so in its header). The emitted
   instructions do not depend on the owner: `call concat`, `call equals`, `struct.get` of the length field.
   The concat mode check goes too: the planner already refuses a non-immutable concat with a located refusal
   (`native-string-output-requirements.ts`), and the resolver offers `emitStringConcat` only when the pack has an
   output resource.
4. The literal lookup keeps its job (it selects which binding a literal uses) but always uses the owner/value index the
   planner builds anyway (`literalIndex`), now stored on the owner at reservation instead of only for the canonical
   census. The linear `findIndex` fallback is deleted. The binding is read from `pack.strings.literals[index]` (the
   same object the literal inventory's `requests[index].binding` returns) instead of through the authenticating
   inventory accessor.

What is kept, and why:

- The literal tuple lookup and its refusal "literal tuple is outside the closed projection plan": it is the selection
  itself, not a re-check, and costs O(literals with the same owner and spelling).
- The `string.len` carrier-field selection (`preparedStringLenProvider`): it reads the policy's provider, which a
  host-length policy can make non-native. O(providers), independent of the pack.
- `tx.physicalIndex` in the literal emit: the ledger's own O(1) phase check, which #7380 keeps in production.
- The duplicate-fill and incomplete checks at fill and at completion (once per compile).

Reuse: the planner's existing `literalIndex`; the literal pack's existing `literals` array. Nothing new is added.

Code-quality acceptance: no new helper, cache, flag or WeakMap; the emitters become plain reads; no function in the
file grows; the file shrinks.

Tests that leave (forged-plan tests of the deleted mechanism, per #7380):

- `tests/issue-7354-str-emitter-requests.test.ts`: the two `it.each` blocks that forge an owner or a provider for
  concat / eq / len. The behaviour test ("realises each operation") and the carrier-field refusal stay.
- `tests/issue-7354-perf-string-authentication.test.ts`: "re-authenticates a settled plan after a shared prototype
  gains a field" (it expects an emit to re-run the input check).
- `tests/issue-3518-native-string-value-materialization.test.ts`: the foreign-ledger half of "rejects copied/foreign
  packs" (the copy still fails: the owner lookup misses).

## Acceptance

- `npm run -s check:prepared-bytes` output identical to base; acorn prefix sha1 identical (N=200 `5f63db74cb0f`,
  N=300 `247196953771`).
- An emit costs O(1) in the size of the pack: the `emitPreparedNativeStringLiteral` frame no longer grows with N.
- Typecheck, the ratchet gates, and the touched-module tests with `JS2WASM_VALIDATE_PREPARED=1`.

## Left for the rest of #7380 step 5b

- `nativeStringValueReservationInventory(_tx, pack)` keeps its unused ledger parameter. It shares the signature of the
  sibling `*ReservationInventory` accessors, which become field reads together in the rest of 5b; and one caller,
  `tests/issue-3518-native-getter-resource-join.test.ts`, has 7 tests red on main (an IR verifier error in its fixture
  program, identical on base), so the changed-test gates of the commit and push hooks refuse any edit of that file.
- `requireCompletedNativeStringValues` and the sub-pack `requireCompleted*` it calls (M3), run a fixed number of times
  per compile, not per emit.

## Review

Round 1 (2026-12-03), adversarial review of `b69ec825`: correctness MET, quality MET.

- a (fixed): the resolver's return type spelled out parameters no arm reads. It now declares only what the arms take
  (the concat, eq and len arms take none), and the `IrStringConcatMode` / `IrStringLengthProvider` imports that
  existed only for it are gone. Not a `Pick` of `IrLowerResolver`: that type lives in `src/ir/backend/lower-contracts.ts`,
  and `scripts/check-compiler-boundaries.mjs` refuses the edge from `src/backend/wasmgc` to it (tried, 5 new
  violations). The narrower type stays assignable to `IrLowerResolver` at the consumer.
- e (fixed): the `canonicalDemands` local, which served the deleted identity comparison, is inlined.
- f (fixed): the comment on `requireCompletedNativeStringValues` narrated its callers inexactly; it now states the
  constraint (not for the emit path, its cost grows with the pack).
- g (fixed): two seal tests in `issue-7354-perf-string-authentication` were named after emit loops that no longer
  relate to the assertion; renamed, and the emit loops that asserted nothing dropped.
- b (accepted): `_tx` stays, recorded above under what remains for 5b.
- c (rebutted): a guard for a missing equality resource would be a branch that cannot occur; the plan selects the
  resource for every executable `string.eq`, and the bodies lowered are that census.
- d (rebutted): as planned.
- h (rebutted): predates this change.
