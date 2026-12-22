---
id: 8595
title: "Prepared IR path: a computed string in the frame of an async function or generator"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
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

# #8595 — a computed string in the frame of an async function or generator

## Problem

An async function or generator that computes a string and reads it in a later step compiles, becomes an abort body with
the recorded reason `<name>: its frame cannot hold value <n> of type string`, and traps when called. No suspension is
needed. Probes on `e80128c0c5` (PR 8509's head), 2026-12-22; node prints the third column:

| Program | Prepared | node |
| --- | --- | --- |
| `async function f(a) { print(a.join("-") + 1); } f([1, 2]);` | traps | `1-21` |
| `var t = 0; async function f(a) { print(t + " " + a.join()); } f([1, 2]);` | traps | `0 1,2` |
| `async function f(p, q) { return String(q) + (await p); } f(1, 2).then(print);` | traps | `21` |
| `async function f(p, q) { var s = String(q); await p; return s; } f(1, 2).then(print);` | traps | `2` |
| `function* g(q) { yield \`${q}-${yield 1}\`; }`, resumed with 3 | traps | `2-3` |
| `"a" + (await p)`, `"x" + q + (await p)`, `"then " + a.join()` | right | |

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

**Refuse at select:** the lowering of a generator closure already asks `unframedGeneratorBody` before it claims the
body, so what stays refused is an abort body by name. The selector sees syntax only and has no value types; it cannot
tell these programs apart cheaply.

**Quality criterion:** no second list of frame types, no conversion outside the helper boundary and the entry.

**Correctness criteria:** the test file prints as node does; the generator, async and method-name tests stay green; the
directories below lose no pass; a program without a generator or async function is byte-identical.

## To do

- Census of the recorded reasons, before and after, with date and head.
- The tests of #8123, #8124, #8125, #8128, #8137, #8139, #8190, #8318 (`issue-8387`), #8348 and
  `generator-method-names`: not run yet on this branch.
- Other types the census names: add a row to the table where the same rule covers them.

## Left

- `yield "a" === "b"`: `string.eq` has a plain i32 result, which a yield refuses. On main too.
