---
id: 9166
title: "IR path: toString and valueOf of numbers and Booleans in small programs"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-primitive-tostring
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: primitive-members
goal: ir-full-coverage
sprint: current
parent: 8980
related: [7350, 8266, 8474, 8600]
---

# #9166 — conversions of numbers and Booleans on the IR path

## Problem (measured 2026-12-24, main 9ac24ae03 and 886be969e)

With `compile(source, { ir: true })` these stop with "Not supported by js2: member read 'toString' of a number needs
Number.prototype's properties", in a program that holds the prototypes for no other reason:

    const x = 5; x.toString();
    const a = [true]; a[0].toString();
    const f = (v) => v.toString(); f(1);

#8266 left this out: `programObjects` reserves a primitive's prototype only for a wrapper constructor, a sloppy `this`
or `toFixed` and its like.

Behind it is a crash of the compiler. A program whose only number formatting has a constant radix other than 10
(`new Number(255).toString(16)`) calls the formatter's radix body but not its adapter, and the runtime manifest demands
the formatter only for the adapter: "missing or duplicate formatter provider". 20 tests of
`tests/issue-7350-b3e-number-radix.test.ts` fail on main for this reason. Reserving the prototypes brings more programs
there, so both are fixed together.

## Implementation Plan

- `programObjects` (`src/ir/objects/source-plain-objects.ts`) reserves Number.prototype and Boolean.prototype where the
  source reads a conversion method that may be Object.prototype's (`mayReadRoot`, so also of an untyped value), or off a
  receiver typed as a number or a Boolean (`scalarTyped`, new in `source-member-owners.ts`, beside its siblings).
- `NUMBER_FORMAT_ADAPTER` (`src/ir/runtime/native-async-callables.ts`) names the adapter once. The two demand walks,
  `prepareIrProgramRuntimeCallables` and `prepareWholeProgramRuntimeManifest`, ask the existing `numberFormatEntries`
  whether a call reaches the formatter, and then demand the adapter.

## Acceptance Criteria

- [x] `tests/issue-9166-conversions-of-numbers-and-booleans.test.ts` answers what node answers.
- [x] All of `tests/issue-7350-b3e-number-radix.test.ts` passes (20 failed before).
- [x] A program that reads no conversion method keeps its size.
- [x] Code quality: no second enumeration of conversion reads or of formatter calls.

## Results

- Size: about 6 kB more (1.7 kB compressed) of about 150 kB, only in a program that reads a conversion method.
- Tests of #7350, #8266 and #8474 expected the old stop: the first two have none any more, the one of #8474 uses `constructor` instead.
- test262 b363f29d3c, IR path, standalone: 243 files that use a conversion method, of 412 picked (all of Number and
  Boolean, a sample of the rest; the run was cut at its time limit), have the same verdicts with and without the change.

## Not covered

- A conversion read through a constant (`const k = "toString"; x[k]()`), as before for `toFixed`.
- A radix that is a string, and the numbers the radix formatter cannot print (#7653). `toLocaleString` has no grouping.
- `x.constructor` and a missing member of a number or a Boolean still need the prototype to be held for another
  reason.

## Review

An independent review compared about 150 programs with node and main and found no program that worked before and fails
now. Its points on the code (the provider's target check, one name for the adapter, a test that added nothing) are
done; the gaps it named are listed above.
