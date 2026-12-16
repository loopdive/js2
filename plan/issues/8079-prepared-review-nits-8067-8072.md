---
id: 8079
title: "Prepared review nits of #8067 and #8072: realm-literal comment, resolver options, shared realm-error answers"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: low
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [8067, 8072]
---

# Remaining review findings of #8067 (PR #8153) and #8072 (PR #8159)

## Problem

The fresh-context reviews of the two merged PRs left five findings:

1. `src/frontend/builtins/prepare-ordinary-object-access.ts`: the `preparedRealmLiteral` comment says the typed
   lowering on a lane without a realm is what "the selector admits or refuses". On linear it is refused at lowering
   time instead (`demoteToLegacy` in `src/ir/from-ast.ts` throws `IrUnsupportedError`, which becomes the unit's abort
   body).
2. `tests/issue-3518-ordinary-object-access-source-plan.test.ts` called `prepareOrdinaryObjectAccessResolver` with 4
   of its 6 arguments since #8153 changed the signature, and failed 17 of its 27 cases on main.
3. `prepareOrdinaryObjectAccessResolver` took the positional Boolean `realmOwnsLiterals` after two callbacks: a call
   site read `() => false, () => false, true`.
4. `src/ir/program/dynamic-string-repeat.ts` passed the raw contract name `"js.object.create-range-error"` next to the
   exported `REALM_TYPE_ERROR`; `number-to-string-radix.ts` and `dynamic-number-format-methods.ts` spelled the same
   RangeError arm by hand (`realmErrorThen({ ...b, carrier: CARRIER }, "js.object.create-range-error", …,
   b.intrinsic(instr, "js.value.undefined", [], r))`), which is `realmErrorAnswer`.
5. `src/ir/program/dynamic-bigint.ts` built its SyntaxError and RangeError arms by hand (`xErrorOf(errors(b), text)`
   plus `b.unreadAnswer(instr, r, CARRIER)`) because `realmErrorAnswer` took only a constant message.

## Implementation Plan

Measured on main 5980b8bad8 (2026-12-16): finding 2 is 17 failing cases of 27 in the named test file.

Target structure (all in the modules that already own each concern; no new module):

- `src/ir/program/dynamic-realm-calls.ts` owns every realm-error arm. Add a module-private `REALM_RANGE_ERROR` next
  to `REALM_TYPE_ERROR`, and a `RealmErrorMessage` (a constant string, or the instructions that write a run-time
  message into the value they are given) that `realmError` accepts. Add `rangeErrorAnswer` and `syntaxErrorAnswer`
  next to `typeErrorAnswer`, all three thin parameterisations of the one `realmErrorAnswer`.
- Remove the duplicates this replaces: the hand-built arms in `dynamic-string-repeat.ts`,
  `number-to-string-radix.ts`, `dynamic-number-format-methods.ts` and `dynamic-bigint.ts` (its `errors(b)` adapter
  goes); `rangeErrorOf` / `syntaxErrorOf` (bigint was their only user) go; `realmErrorThen` and `realmErrorAnswer`
  become module-private (no caller outside remains).
- `prepareOrdinaryObjectAccessResolver` takes one `OrdinaryObjectAccessLane` options object (`carries`,
  `needsDynamicCarrier`, `realmOwnsLiterals`), destructured in the signature so the body is unchanged; the one
  production caller (`src/ir/program-source-units.ts`) and both tests are updated.
- The contract-table rows that define `"js.object.create-range-error"` (runtime manifest, callable declarations,
  backend binder, `native-realm-requirements.ts`) keep the literal, as they do for the TypeError contract: they are the
  contract's definition, not a raising site.

Acceptance criteria:

- Correctness: `tests/issue-3518-ordinary-object-access-source-plan.test.ts` passes (27/27);
  `tests/prepared-ascii-token-region.test.ts` passes; no behaviour change.
- Byte identity: `npm run -s check:prepared-bytes` output identical to main; the BigInt, `repeat`,
  `toString(radix)`, `toFixed` and `toPrecision` RangeError/SyntaxError programs (`.tmp` probe) compile to identical
  bytes.
- Code quality: no raw `"js.object.create-range-error"` at a raising site; no hand-built `…ErrorOf` + unread answer arm
  left; the three `…ErrorAnswer` exports differ only in their contract.

## Result

See the PR body for measurements.
