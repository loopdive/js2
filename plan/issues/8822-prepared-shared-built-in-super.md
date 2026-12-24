---
id: 8822
title: "Prepared path: one shared function for `super(…)` of a built-in parent instead of a copy at every class"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: class-extends
goal: ir-full-coverage
parent: 8509
related: [7777, 8167, 8441, 8570, 8575, 8585, 8694]
---

# One shared function for `super(…)` of a built-in

## Problem

A `super(…)` finds its parent by identity (#8441), because the parent is read at run time. Each derived class therefore
wrote the construction of **every** built-in the program names in an `extends` clause: n classes over n built-ins hold
n × n constructions. Deno's and Node's `primordials.js` hold eight and more such classes (SafeMap, SafeWeakMap, SafeSet,
SafeWeakSet, SafeRegExp, SafePromise, SafeWeakRef, SafeFinalizationRegistry).

Measured 2026-12-23 on main `d80713a39e`: one class per built-in, each with `constructor(...a) { super(...a); }` and one
`new`, over Map, WeakMap, Set, WeakSet, WeakRef, FinalizationRegistry, Promise, RegExp, Array, Error, Date, ArrayBuffer.

| Classes | Module |
| --- | --: |
| 1 | 152,487 B |
| 4 | 601,460 B |
| 8 | 1,233,903 B |
| 12 | 1,717,474 B |

## The two weak classes

`class SafeWeakRef extends WeakRef` and `class SafeFinalizationRegistry extends FinalizationRegistry` (Deno's
`00_primordials.js`, lines 455 to 475) need no code: #8570 brought them with the family `weakHolder`, and its tests hold
a subclass of each. This issue adds the rows that were not pinned: the default constructor, `Reflect.construct` with
another new.target, each kind of invalid target and callback, a class of such a class, and both beside other built-ins.

## Implementation Plan

The pattern exists (#8575, #8585): a site calls a helper symbol, whose one function the program lifts. No new mechanism.

| Module | Change |
| --- | --- |
| `src/ir/program/to-primitive-variants.ts` | the helper symbol `SUPER_BUILTIN_HELPER` and its function `__super_builtin(parent, prototype, args)` in the table |
| `src/ir/program/dynamic-class-heritage.ts` | `superConstruct` keeps the choice between a source parent and a built-in; the built-ins' ladder leaves it as `builtinSuper`, written in place or as the shared function's body |
| `src/ir/program/dynamic-value-legalization.ts` | one row in the table of helper algorithms |

- `dynamic-builtin-super.ts` stays as it is: PRs 8578, 8690, 8691, 8694 and 8697 change it.
- The site keeps the parent's test for a source function, so `super(…)` of a source class takes the path it took.
- A program that names no built-in as a heritage calls nothing new and stays byte-identical. In a program that reads a
  `Symbol` that is not the realm's, the site keeps the algorithm, as with #8585 (`sharesConverting`): the refusal of a
  construction that converts then stays the site's. A binding named `Symbol` that nothing reads does not count, and
  shares.
- A run-time abort inside the construction has the shared function as its frame. The text stays.

Acceptance:

- Correctness: the subclasses of every family agree with node, also as the program's first statement.
- Module size grows by a constant per class, not by a construction per class and built-in.
- Programs without a built-in heritage are byte-identical; `new` of such a class is not slower beyond the noise.
- Code quality: no second ladder, no second table, no selector for the family.

## Result

Measured 2026-12-23 against main `d80713a39e`, one compile per row and lane, on a machine with other lanes. The CPU column
is a single run: read it as an order of magnitude.

| Program | Module | CPU of the compile |
| --- | --: | --: |
| 1 class | 152,487 → 151,834 B | 3.5 → 4.1 s |
| 4 classes | 601,460 → 312,560 B | 10.3 → 5.2 s |
| 8 classes | 1,233,903 → 534,461 B | 25.3 → 10.5 s |
| 12 classes | 1,717,474 → 588,854 B | 35.8 → 10.4 s |
| Deno's Safe classes, verbatim, without SafeRegExp | 1,621,280 → 479,436 B | 39.3 → 13.4 s |

Deno's classes ran over a `makeSafe` that only returns the class: the real one stops at other gaps. SafeRegExp is refused
beside a program that uses `Symbol` (PR 8438). In the program with 8 classes a constructor was 50,630 lines of WAT and is 2,173.

- Loops of 500,000 to 1,000,000 `new` of a class held in an array, median of 11 processes in turn; the last column is a
  copy of the base, which is the noise.

| Loop | Base | This change | Copy of the base |
| --- | --: | --: | --: |
| `extends WeakRef`, alone | 476 ms | 486 ms | 531 ms |
| `extends Map`, alone | 379 ms | 397 ms | 405 ms |
| `extends WeakRef`, last of 8 built-ins | 1,258 ms | 1,277 ms | 1,365 ms |
| `extends Map`, first of 8 built-ins | 742 ms | 714 ms | 758 ms |
| a source parent, beside `extends Map` | 654 ms | 624 ms | 719 ms |

- The 805 programs of `scripts/prepared-byte-identity.mts`: byte-identical.
- 130 test262 files with `extends <built-in>`, compiled with the harness and run with both compilers: no outcome changed.
- **Simplified:** `superConstruct` lost the built-ins' ladder (6 lines), which stands in one named function; the emitted
  copies are gone. A class of one built-in costs up to 40 bytes more (the call).

Left: `new` of a value has a ladder of its own over the constructors the program holds, once per operand count
(`__construct:<n>`, 48,000 lines of WAT each in the program with 8 classes, which reads them as values). PR 8691 rewrites that place.
`super.deref()` and any other `super` property stay refused (#8167).
