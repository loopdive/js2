---
id: 8595
title: "Prepared IR path: a computed string in the frame of a generator"
status: done
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: current
depends_on: [8348]
related: [8123, 8190, 8318, 8333, 8415]
---

# #8595 — a computed string in the frame of a generator

## Problem

A generator that computes a string and reads it in a later step compiles, becomes an abort body with the recorded reason
`<name>: its frame cannot hold value <n> of type string`, and traps when called. No suspension is needed:
``function* g(q) { yield `${q}-${yield 1}`; }``, resumed with 3, traps; node answers `2-3`.

An async function of the open lane (#8415, PR 8509) runs as such a body too and stops at the same place. On main it is
refused before it has a frame, so this issue neither changes nor tests one.

## Cause

`prepareLinearSuspendingIrFunction` (`src/ir/async/async-linear-prepare.ts`) lifts each ordinary instruction of the
body into a helper and passes values between helpers through the plan. A plan value has to be a frame scalar
(`isNativeFrameValue`: i32, i64, f32, f64, externref, Boolean). A string constant is repeated in each reader, and
`fuseInstructions` moves a string with one deferrable reader into that reader. Every other string is refused by
`unframedGeneratorBody`.

## Implementation Plan

**One table** says how the frame holds a value of a type (`src/ir/core/frame-forms.ts`): as it is (scalar, Boolean), as
its `externref` view (`boxed`, `closure`, `string`), or not at all. The verifier's rule for `coerce.from_externref`, the
generator entry and the producer ask it.

**One place converts**: the boundary of a derived helper (`src/ir/core/frame-held-values.ts`, `overFrameFields`). A
helper takes the view and derives the value, and answers a view for a value it makes. The plan keeps its value numbers
and gives them the field's type, so slots, joins, suspensions and spills do not change.

**What this removes:** #8348's conversion at the two builder calls that make a cell or a closure (`frameHeld` in
`builder.ts`), and `closureRegions`, which kept a closure read twice inside one helper.

**A literal the plan itself reads** (`c ? (yield 1, "a") : String(y)`) needs a definition of its own beside the copies
in its readers: `tails` in `helperEmitter`.

**Depends on #8671:** an array pattern in a generator body crashed the compiler. With a string in the pattern main refused
by name first, so this change alone would turn refusals into crashes.

**Refuse at select:** the lowering of a generator closure already asks `unframedGeneratorBody` before it claims the
body, so what stays refused is an abort body by name. The selector sees syntax only and has no value types; it cannot
tell these programs apart cheaply.

**Quality criterion:** no second list of frame types, no conversion outside the helper boundary and the entry.

**Correctness criteria:** the test file prints as node does; the generator, async and method-name tests stay green; the
524 test262 files below lose no pass; a program without a generator or async function is byte-identical.

## Result (2026-12-23)

- test262: no file changes. 524 files (generator statements, `yield`, `await`, async arrows, `Array/fromAsync`, `AsyncFunction`), main `373a3c8478` against
  `888790c30b`, same status and refusal in every one. The gain is in ordinary programs.
- Emitted code: the 805 programs of `scripts/prepared-byte-identity.mts` are identical to main `373a3c8478`.
- Tests of #7874, #8123, #8124 and #8125 that used a held string as their refused body use `yield "a" === "b"` now, which
  the producer refuses. No program is known that still reaches "its frame cannot hold value"; the check stays, because a
  value type added later must be refused by name.

## Left

- `yield "a" === "b"`: `string.eq` has a plain i32 result, which a yield refuses. On main too; the refusal tests use it.
